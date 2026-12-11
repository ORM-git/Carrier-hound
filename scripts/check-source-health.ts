/** Scheduled source-health gate: service-role read of recent ingest_runs.
 * Exit 1 on degraded evidence, 2 on missing/unavailable evidence; never 0 silently. Alert delivery/paging is
 * intentionally outside this script.
 *
 * 2026-12-12: an amber "incomplete" verdict (cycles that did not finish, no shard that failed) used to fall into
 * the catch-all `status !== "healthy"` branch below, attempt an unavailable alert and exit 2, so the cron job went
 * red while the classifier was saying nothing had failed. The exit code is now decided by decideSourceHealthGate,
 * which is unit-tested for exactly that combination: incomplete with judged freshness exits 0 and attempts no alert.
 */
import { createClient } from "@supabase/supabase-js";
import * as fs from "fs";
import * as path from "path";
import { findDeadEnabledTargets, findNewDeadTargets, type DeadTarget } from "./lib/dead-targets";
import { deadFromProbe, probeTargets } from "./lib/dead-target-probe";
import { dispatchAppsScriptMail } from "../src/lib/early-access/gmail";
import { sendSourceHealthAlert, type SourceHealthAlertKind } from "../src/lib/observability/sourceHealthEmail";
import { evaluateSourceFreshness, evaluateSourceHealth, evaluateSuccessGaps } from "../src/lib/observability/sourceHealth";
import { evaluateRadarFreshness } from "../src/lib/observability/radarFreshness";
import { decideSourceHealthGate } from "../src/lib/observability/sourceHealthGate";

const MAX_FAILURES_IN_WINDOW = 1;
const STALE_AFTER_HOURS = Number(process.env.SOURCE_HEALTH_STALE_HOURS) || 12; // GitHub delivers only 2-3 of the 6 daily 4h ingest slots; healthy gaps reached 11.3h (week of 2026-11-15), so 8h false-alarmed.
// Row 46: per-source freshness (#791) wired into this gate. Opt-in: without SOURCE_HEALTH_EXPECTED_SOURCES
// (comma-separated) the evaluator returns not_configured and the gate keeps its old behavior exactly.
const EXPECTED_SOURCES = (process.env.SOURCE_HEALTH_EXPECTED_SOURCES || "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
const SOURCE_STALE_AFTER_HOURS = Number(process.env.SOURCE_HEALTH_SOURCE_STALE_HOURS) || 24;
// Row 46 / 12 Dec: the stale-success rule above answers "how old is the newest success right now", and this gate runs
// once a day, so it can only sample a gap rather than see it - a 23h outage that opens at 05:00 and closes at 04:00
// reads healthy at 04:30. The largest completed-cycle gap in the window is the same single query and catches exactly
// that. 8h is set from the observed distribution, not from the intended cadence: success-to-success over 4-12 Dec had
// a 1.33h median, and four of those eight days carried a gap over 11h (worst 22.9h), so anything near the median would
// fire constantly and anything above 12h would miss the outages that actually happened. */
const MAX_SUCCESS_GAP_HOURS = Number(process.env.SOURCE_HEALTH_MAX_GAP_HOURS) || 8;
// The last five successful refreshes before #1937 were workflow_dispatch runs, spaced 3.82-4.20h apart
// by dispatch time. The last scheduled attempt (11 Dec) failed. The */10 refresh cron landed on main
// around 17:50 UTC on 12 Dec; the observed cadence may change. The 6h threshold allows a missed refresh
// against that observed cadence. It is lag versus the newest completed ingest, not wall-clock payload age.
// This gate samples once daily at 04:30 UTC (source-health-cron.yml: 30 4 * * *), not on every refresh.
const MAX_RADAR_LAG_HOURS = Number(process.env.SOURCE_HEALTH_MAX_RADAR_LAG_HOURS) || 6;
const RADAR_URL = process.env.SOURCE_HEALTH_RADAR_URL || "https://careermonke.com/api/radar";

/** header.dataAsOf from the live payload, or null when the site cannot be read. Never throws. */
async function readRadarDataAsOf(): Promise<string | null> {
  try {
    const res = await fetch(`${RADAR_URL}${RADAR_URL.includes("?") ? "&" : "?"}_cb=${Date.now()}`, {
      headers: { accept: "application/json" },
    });
    if (!res.ok) return null;
    const body: any = await res.json();
    const v = body?.header?.dataAsOf;
    return typeof v === "string" && v.trim() ? v : null;
  } catch {
    return null;
  }
}

// Row 46: the failing run also emails the owner (SOURCE_HEALTH_ALERT_EMAIL, else EARLY_ACCESS_NOTIFY_EMAIL) through the
// existing Apps Script mail route. Exit codes are unchanged. Not configured = a notice, never a crash. This step
// passes neither variable, so on this workflow the call is an attempt that ends in a notice, not a delivered email.
async function emailAlert(kind: SourceHealthAlertKind, summary: string): Promise<void> {
  const runUrl = process.env.GITHUB_SERVER_URL && process.env.GITHUB_REPOSITORY && process.env.GITHUB_RUN_ID
    ? `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}`
    : undefined;
  const r = await sendSourceHealthAlert({ kind, summary, runUrl, at: new Date().toISOString() }, process.env, dispatchAppsScriptMail);
  if (r.reason === "sent") console.log("[SOURCE-HEALTH] alert email sent.");
  else console.log(`::notice::source-health alert email not sent (${r.reason}); set APPS_SCRIPT_MAIL_URL, APPS_SCRIPT_MAIL_SECRET and SOURCE_HEALTH_ALERT_EMAIL.`);
}

/**
 * Issues-doc row 35: an enabled target whose fetches keep failing.
 *
 * Evidence is already collected: job_fetch_evidence records one row per board fetch, and a failed
 * fetch lands as completeness_reason = "page_error". A board that failed at least twice in the
 * window AND produced no successful fetch at all is a candidate. The second half matters: one bad
 * minute on a healthy board must not page anyone.
 *
 * Being a candidate is not being dead. The evidence row carries no HTTP code, so a 404 and a 60s
 * per-board timeout look identical in it; 141 SmartRecruiters boards sat in exactly that state
 * while their APIs answered 200. So each candidate is probed once against the provider's own list
 * endpoint, and only a 404 or 410 fails the gate.
 */
const DEAD_TARGET_WINDOW_HOURS = 24;

async function findDeadTargets(client: ReturnType<typeof createClient>): Promise<DeadTarget[]> {
  const since = new Date(Date.now() - DEAD_TARGET_WINDOW_HOURS * 60 * 60 * 1000).toISOString();
  const { data, error } = await client
    .from("job_fetch_evidence")
    .select("source,board,completeness_reason,created_at")
    .eq("completeness_reason", "page_error")
    .gte("created_at", since)
    .limit(1000);
  if (error) throw new Error(`job_fetch_evidence query failed: ${error.message}`);

  const targets = JSON.parse(
    fs.readFileSync(path.join(process.cwd(), "scripts/config/companies-scheduled.json"), "utf8")
  );
  const candidates = findDeadEnabledTargets(data ?? [], targets);
  if (candidates.length === 0) return [];

  // A board with even one non-error fetch in the window is alive, whatever else it did.
  const boards = Array.from(new Set(candidates.map((c) => c.board)));
  const { data: alive, error: aliveError } = await client
    .from("job_fetch_evidence")
    .select("source,board")
    .in("board", boards)
    .neq("completeness_reason", "page_error")
    .gte("created_at", since)
    .limit(1000);
  if (aliveError) throw new Error(`job_fetch_evidence liveness query failed: ${aliveError.message}`);

  const aliveKeys = new Set((alive ?? []).map((r: { source: string; board: string }) => `${String(r.source).toLowerCase()}:${String(r.board).toLowerCase()}`));
  const failing = candidates.filter((c) => !aliveKeys.has(`${c.source.toLowerCase()}:${c.board.toLowerCase()}`));
  if (failing.length === 0) return [];

  // Only a gone board is dead. A timeout, a 5xx, a 429 or no answer at all is not evidence of
  // death, and calling a slow board dead is worse than no guard: it pages about a working source.
  const probed = await probeTargets(failing.map((c) => ({ id: c.id, type: c.source, target: c.board })));
  const counts = { dead: 0, alive: 0, unknown: 0 };
  for (const r of probed) counts[r.outcome] += 1;
  console.log(
    `[DEAD-TARGETS] probed ${failing.length} failing enabled target(s): ${counts.dead} gone (404/410), ` +
      `${counts.alive} answered, ${counts.unknown} unknown or unprobed.`
  );
  const deadIds = new Set(deadFromProbe(probed).map((s) => s.id));
  return failing.filter((c) => deadIds.has(c.id));
}

/** The set that was already dead when the guard landed; only targets outside it fail the gate. */
function readDeadTargetBaseline(): string[] {
  const p = path.join(process.cwd(), "scripts/config/dead-targets-baseline.json");
  if (!fs.existsSync(p)) return [];
  const parsed = JSON.parse(fs.readFileSync(p, "utf8"));
  return Array.isArray(parsed?.known_dead) ? parsed.known_dead : [];
}

async function main() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY;
  if (!url || !key) throw new Error("Supabase service-role env is required.");

  const client = createClient(url, key);
  const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const { data, error } = await client
    .from("ingest_runs")
    .select("started_at,finished_at,status,per_source_counts")
    .gte("finished_at", since)
    .order("finished_at", { ascending: false })
    .limit(50);
  if (error) throw new Error(`ingest_runs query failed: ${error.message}`);

  // A run that is in flight has finished_at null, so the window above (which filters on finished_at) cannot see it: an
  // empty window during a run would read as "no data" when the truth is "the run is happening". Ask for in-flight rows
  // directly and let that be the verdict when nothing has completed yet.
  const { data: inFlightRows } = await client
    .from("ingest_runs")
    .select("started_at,status")
    .eq("status", "running")
    .order("started_at", { ascending: false })
    .limit(5);
  const inFlight = (inFlightRows ?? []).filter((r: any) => r && r.status === "running");

  const nowIso = new Date().toISOString();
  const result =
    (data ?? []).length === 0 && inFlight.length > 0
      ? {
          status: "in_progress" as const,
          reason: `No completed ingest run in the window; ${inFlight.length} run(s) still in flight, newest started ${inFlight[0].started_at}.`,
        }
      : evaluateSourceHealth(data ?? [], { maxFailuresInWindow: MAX_FAILURES_IN_WINDOW, staleAfterHours: STALE_AFTER_HOURS }, nowIso);
  const freshness = evaluateSourceFreshness(
    data ?? [],
    { expectedSources: EXPECTED_SOURCES, sourceStaleAfterHours: SOURCE_STALE_AFTER_HOURS },
    nowIso
  );
  const successGaps = evaluateSuccessGaps(data ?? [], { maxGapHours: MAX_SUCCESS_GAP_HOURS }, nowIso);
  // The radar is a separate failure: ingest can be perfectly healthy while the globe serves an old number.
  const newestCompleted = (data ?? [])
    .map((r: any) => (r?.status === "success" || r?.status === "warning" ? r?.finished_at : null))
    .filter((v: any) => typeof v === "string")
    .sort()
    .pop();
  const radarFreshness = evaluateRadarFreshness({
    payloadDataAsOf: await readRadarDataAsOf(),
    newestIngestFinishedAt: newestCompleted ?? null,
    now: nowIso,
    maxLagHours: MAX_RADAR_LAG_HOURS,
  });
  // The record first: the verdict, its reason, the freshness judgement and the largest gap, in one machine-readable line.
  console.log(JSON.stringify({ ...result, freshness, successGaps, radarFreshness }));

  // Row 35: a target that 404s on every fetch is a dead source, not a slow one, and it must fail the gate rather
  // than sit in the log as a warning nobody reads. Known-dead targets (the baseline that landed with this guard) are
  // reported and do not fail; anything new does.
  const dead = await findDeadTargets(client);
  const knownDead = readDeadTargetBaseline();
  const newDead = findNewDeadTargets(dead, knownDead);
  if (dead.length) {
    console.log(`[DEAD-TARGETS] ${dead.length} enabled target(s) failing every fetch, ${knownDead.length} of them already known.`);
  }
  if (newDead.length) {
    const list = newDead.map((d) => `${d.id} (${d.failures} failed fetches, last ${d.lastFailureAt})`).join("; ");
    console.error(`[DEAD-TARGET-ALERT] newly dead enabled targets: ${list}`);
    await emailAlert("degraded", `newly dead targets still enabled: ${newDead.map((d) => d.id).join(", ")}`);
    process.exit(1);
  }

  const decision = decideSourceHealthGate({
    health: result,
    freshness,
    expectedSourceCount: EXPECTED_SOURCES.length,
    successGaps,
    radarFreshness,
  });
  // A gap is not a failure. Cycles that ran out of time with no failed shard are reported as amber and the job
  // passes; a run of gaps that outlives staleAfterHours has already escalated to degraded, which exits 1 above.
  if (decision.notice) console.log(`::notice::${decision.notice}`);
  if (decision.error) console.error(decision.error);
  if (decision.alert) await emailAlert(decision.alert.kind, decision.alert.summary);
  if (decision.message) console.log(decision.message);
  process.exit(decision.exitCode);
}

main().catch((error) => {
  console.error("[SOURCE-HEALTH-UNAVAILABLE]", error.message || error);
  process.exit(2);
});
