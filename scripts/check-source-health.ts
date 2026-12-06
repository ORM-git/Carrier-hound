/** Scheduled source-health gate: service-role read of recent ingest_runs.
 * Exit 1 on degraded evidence, 2 on missing/unavailable evidence; never 0
 * silently. Alert delivery/paging is intentionally outside this script. */
import { createClient } from "@supabase/supabase-js";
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
