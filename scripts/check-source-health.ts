/** Scheduled source-health gate: service-role read of recent ingest_runs.
 * Exit 1 on degraded evidence, 2 on missing/unavailable evidence; never 0 silently. Alert delivery/paging is
 * intentionally outside this script.
 *
 * 2026-12-12: an amber "incomplete" verdict (cycles that did not finish, no shard that failed) used to fall into
 * the catch-all `status !== "healthy"` branch below, attempt an unavailable alert and exit 2, so the cron job went
 * red while the classifier was saying nothing had failed. The exit code is now decided by decideSourceHealthGate,
 * which is unit-tested for exactly that combination: incomplete with judged freshness exits 0 and attempts no alert.
 */
import { appendFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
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
async function emailAlert(kind: SourceHealthAlertKind, summary: string): Promise<boolean> {
  const runUrl = process.env.GITHUB_SERVER_URL && process.env.GITHUB_REPOSITORY && process.env.GITHUB_RUN_ID
    ? `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}`
    : undefined;
  const r = await sendSourceHealthAlert({ kind, summary, runUrl, at: new Date().toISOString() }, process.env, dispatchAppsScriptMail);
  if (r.reason === "sent") {
    console.log("[SOURCE-HEALTH] alert email sent.");
    return true;
  }
  console.log(`::notice::source-health alert email not sent (${r.reason}); set APPS_SCRIPT_MAIL_URL, APPS_SCRIPT_MAIL_SECRET and SOURCE_HEALTH_ALERT_EMAIL.`);
  return false;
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
  // A delivered alert is the signal; a run that raised one and delivered it is not itself a failure. An alert that
  // could not be delivered is, because then nobody knows - that is the state this workflow was in for a week.
  // The workflow's issue route (#2044) sets SOURCE_HEALTH_ALERT_DELIVERED=1 once it has filed the issue, so delivery
  // counts whichever channel carried it.
  // The workflow needs to know an alert was raised, because a delivered alert exits 0 and `if: failure()` would then
  // never fire the step that files the issue.
  if (decision.alert && process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, "alert=1\n");
  }
  let delivered = false;
  if (decision.alert) {
    delivered = (await emailAlert(decision.alert.kind, decision.alert.summary)) || process.env.SOURCE_HEALTH_ALERT_DELIVERED === "1";
  }
  // Logged on every run, green or not: a green that says nothing is how a working watchdog gets forgotten.
  console.log(
    `[SOURCE-HEALTH] hours since last completed cycle: ${successGaps.maxGapHours ?? "n/a"} ` +
      `(gap open: ${successGaps.open === true}); alert raised: ${decision.alert ? "yes" : "no"}; alert delivered: ${
        decision.alert ? (delivered ? "yes" : "no") : "n/a"
      }`,
  );
  if (decision.message) console.log(decision.message);
  // Only a degraded alert (exit 1) is softened by delivery: a delivered alert is the signal, so the run itself is not
  // a failure. The unavailable code (2) means "the gate judged nothing" and keeps its own meaning whether or not an
  // alert went out - collapsing it to 1 would report "ingest is unwell" when the truth is "we could not tell".
  const exitCode = decision.exitCode === 1 && delivered ? 0 : decision.exitCode;
  process.exit(exitCode);
}

main().catch((error) => {
  console.error("[SOURCE-HEALTH-UNAVAILABLE]", error.message || error);
  process.exit(2);
});
