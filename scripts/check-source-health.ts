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
import { dispatchAppsScriptMail } from "../src/lib/early-access/gmail";
import { sendSourceHealthAlert, type SourceHealthAlertKind } from "../src/lib/observability/sourceHealthEmail";
import { evaluateSourceFreshness, evaluateSourceHealth, evaluateSuccessGaps } from "../src/lib/observability/sourceHealth";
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
  const successGaps = evaluateSuccessGaps(data ?? [], { maxGapHours: MAX_SUCCESS_GAP_HOURS }, nowIso);
  // The record first: the verdict, its reason, the freshness judgement and the largest gap, in one machine-readable line.
  console.log(JSON.stringify({ ...result, freshness, successGaps }));

  const decision = decideSourceHealthGate({
    health: result,
    freshness,
    expectedSourceCount: EXPECTED_SOURCES.length,
    successGaps,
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
