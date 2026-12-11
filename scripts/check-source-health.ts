/** Scheduled source-health gate: service-role read of recent ingest_runs.
 * Exit 1 on degraded evidence, 2 on missing/unavailable evidence; never 0
 * silently. Alert delivery/paging is intentionally outside this script. */
import { createClient } from "@supabase/supabase-js";
import * as fs from "fs";
import * as path from "path";
import { findDeadEnabledTargets, findNewDeadTargets, type DeadTarget } from "./lib/dead-targets";
import { deadFromProbe, probeTargets } from "./lib/dead-target-probe";
import { dispatchAppsScriptMail } from "../src/lib/early-access/gmail";
import { sendSourceHealthAlert, type SourceHealthAlertKind } from "../src/lib/observability/sourceHealthEmail";
import { evaluateSourceFreshness, evaluateSourceHealth } from "../src/lib/observability/sourceHealth";

const MAX_FAILURES_IN_WINDOW = 1;
const STALE_AFTER_HOURS = Number(process.env.SOURCE_HEALTH_STALE_HOURS) || 12; // GitHub delivers only 2-3 of the 6 daily 4h ingest slots; healthy gaps reached 11.3h (week of 2026-11-15), so 8h false-alarmed.
// Row 46: per-source freshness (#791) wired into this gate. Opt-in: without SOURCE_HEALTH_EXPECTED_SOURCES
// (comma-separated) the evaluator returns not_configured and the gate keeps its old behavior exactly.
const EXPECTED_SOURCES = (process.env.SOURCE_HEALTH_EXPECTED_SOURCES || "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
const SOURCE_STALE_AFTER_HOURS = Number(process.env.SOURCE_HEALTH_SOURCE_STALE_HOURS) || 24;

// Row 46: the failing run also emails the owner (SOURCE_HEALTH_ALERT_EMAIL, else EARLY_ACCESS_NOTIFY_EMAIL) through the
// existing Apps Script mail route. Exit codes are unchanged. Not configured = a notice, never a crash.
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

  const nowIso = new Date().toISOString();
  const result = evaluateSourceHealth(data ?? [], { maxFailuresInWindow: MAX_FAILURES_IN_WINDOW, staleAfterHours: STALE_AFTER_HOURS }, nowIso);
  const freshness = evaluateSourceFreshness(
    data ?? [],
    { expectedSources: EXPECTED_SOURCES, sourceStaleAfterHours: SOURCE_STALE_AFTER_HOURS },
    nowIso
  );
  console.log(JSON.stringify({ ...result, freshness }));
  if (result.status === "degraded") {
    console.error(`[SOURCE-HEALTH-ALERT] ${result.reason}`);
    await emailAlert("degraded", String(result.reason ?? "degraded"));
    process.exit(1);
  }
  if (freshness.status === "degraded") {
    const parts = [
      freshness.staleSources.length ? `stale: ${freshness.staleSources.map((s) => `${s.source} (last success ${s.lastSuccessAt})`).join(", ")}` : "",
      freshness.neverSeenSources.length ? `never seen: ${freshness.neverSeenSources.join(", ")}` : "",
    ].filter(Boolean);
    console.error(`[SOURCE-HEALTH-ALERT] per-source freshness degraded - ${parts.join("; ")}`);
    await emailAlert("degraded", `per-source freshness degraded - ${parts.join("; ")}`);
    process.exit(1);
  }
  if (result.status !== "healthy") {
    console.error(`[SOURCE-HEALTH-UNAVAILABLE] ${result.reason || result.status}`);
    await emailAlert("unavailable", String(result.reason || result.status));
    process.exit(2);
  }
  if (freshness.status === "insufficient_evidence" || freshness.status === "invalid") {
    console.error(
      `[SOURCE-HEALTH-UNAVAILABLE] per-source freshness ${freshness.status}` +
        (freshness.insufficientEvidenceSources.length ? `: ${freshness.insufficientEvidenceSources.join(", ")}` : "")
    );
    process.exit(2);
  }
  // Row 35: a target that 404s on every fetch is a dead source, not a slow one, and it must fail
  // the gate rather than sit in the log as a warning nobody reads.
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
  // not_configured keeps the pre-#791 verdict text; configured+healthy names the sources it judged.
  console.log(
    freshness.status === "healthy"
      ? `Source health is healthy; per-source freshness healthy for ${EXPECTED_SOURCES.length} configured source(s).`
      : "Source health is healthy."
  );
}

main().catch((error) => {
  console.error("[SOURCE-HEALTH-UNAVAILABLE]", error.message || error);
  process.exit(2);
});
