/**
 * The source-health gate's decision, kept apart from the side effects that carry it out.
 *
 * scripts/check-source-health.ts used to decide its exit code inline and ended with a catch-all
 * `status !== "healthy"` branch. That branch caught the amber "incomplete" verdict the classifier had just
 * produced: on 2026-12-12 four cancelled dispatches left cycles that never finished and no shard that failed,
 * the classifier said "incomplete", the script printed its notice, fell through to the catch-all, attempted an
 * unavailable alert and exited 2 - so the cron job stayed red and the amber verdict meant nothing. 45 classifier
 * tests and a green CI run coexisted with that red job, because nothing tested the exit path the workflow
 * actually depends on. The decision lives here so one test can pin it.
 *
 * Exit codes, unchanged where they were already right:
 *   1  degraded evidence - a failing shard, a stale success, or a stale per-source record;
 *   2  missing or unavailable evidence - no data, invalid input, or freshness that cannot be judged;
 *   0  healthy, or an amber "incomplete" verdict whose freshness was judged and is fine.
 */
import type { SourceFreshnessResult, SourceHealthResult, SuccessGapResult } from "@/lib/observability/sourceHealth";
import type { RadarFreshnessResult } from "@/lib/observability/radarFreshness";
import type { SourceHealthAlertKind } from "@/lib/observability/sourceHealthEmail";

export interface SourceHealthGateInput {
  health: SourceHealthResult;
  freshness: SourceFreshnessResult;
  /** Configured expected sources, named only in the healthy line. */
  expectedSourceCount?: number;
  /** Largest completed-cycle gap in the window. Absent keeps the gate's previous behaviour exactly. */
  successGaps?: SuccessGapResult;
  /** What the live radar payload is serving against the newest completed ingest. Absent keeps the previous behaviour. */
  radarFreshness?: RadarFreshnessResult;
}

export interface SourceHealthGateDecision {
  exitCode: 0 | 1 | 2;
  /** Amber record, printed with ::notice::. Never a failure on its own. */
  notice?: string;
  /** The line the log shows when the gate fails. */
  error?: string;
  /** The alert to attempt. Absent means no alert is attempted at all. */
  alert?: { kind: SourceHealthAlertKind; summary: string };
  /** The line the log shows when the gate passes. */
  message?: string;
}

function freshnessParts(freshness: SourceFreshnessResult): string {
  return [
    freshness.staleSources.length
      ? `stale: ${freshness.staleSources.map((s) => `${s.source} (last success ${s.lastSuccessAt})`).join(", ")}`
      : "",
    freshness.neverSeenSources.length ? `never seen: ${freshness.neverSeenSources.join(", ")}` : "",
  ]
    .filter(Boolean)
    .join("; ");
}

function freshnessUnavailableError(freshness: SourceFreshnessResult): string {
  return (
    `[SOURCE-HEALTH-UNAVAILABLE] per-source freshness ${freshness.status}` +
    (freshness.insufficientEvidenceSources.length ? `: ${freshness.insufficientEvidenceSources.join(", ")}` : "")
  );
}

export function decideSourceHealthGate(input: SourceHealthGateInput): SourceHealthGateDecision {
  const { health, freshness } = input;
  const expected = input.expectedSourceCount ?? 0;
  let closedGapNotice: string | undefined;

  // A failing shard or a stale success is red, whatever freshness says. These two keep their own exit code and
  // their own alert: one signal must not swallow the other.
  if (health.status === "degraded") {
    const reason = String(health.reason ?? "degraded");
    return { exitCode: 1, error: `[SOURCE-HEALTH-ALERT] ${reason}`, alert: { kind: "degraded", summary: reason } };
  }

  // A gap that is STILL OPEN is a failure: nothing has completed since it started.
  //
  // A gap that opened and closed inside the window is history, and it is reported as a notice instead. The gate used to
  // fail on both, and because the window is seven days, one closed gap kept the cron red for a week - 13 Dec 2026, a
  // 12.5h gap on 11 Dec had every hourly run exiting 1 until roughly 18 Dec. A red that is always red is not a signal,
  // and the one real alert it raised went unread. Red now means the watchdog is broken; an alert means ingest is unwell.
  if (input.successGaps?.status === "exceeded") {
    const g = input.successGaps;
    const summary = `no ingest cycle completed for ${g.maxGapHours}h (${g.from} to ${g.to}), threshold ${g.thresholdHours}h`;
    if (g.open) {
      return { exitCode: 1, error: `[SOURCE-HEALTH-ALERT] ${summary}`, alert: { kind: "degraded", summary } };
    }
    closedGapNotice = `ingest had a ${g.maxGapHours}h gap this week that has since closed (${g.from} to ${g.to}, threshold ${g.thresholdHours}h) - history, not a live failure; the job passes.`;
  }

  // The globe is stale even though ingest is healthy: the refresh is not picking up what ingest finished. Read from the
  // live payload, so a refresh run that completed and wrote nothing cannot hide here.
  // The payload is serving counts while making no freshness claim, and ingest is completing normally: the site cannot
  // say when its data is from. Distinct from `behind`, which is a measured lag, and from `insufficient`, which means
  // there was nothing to judge - this verdict exists so the check can fire at all in that state.
  if (input.radarFreshness?.status === "missing") {
    const r = input.radarFreshness;
    const summary = `radar payload carries no dataAsOf while ingest is current (threshold ${r.thresholdHours}h): ${r.reason}`;
    return { exitCode: 1, error: `[SOURCE-HEALTH-ALERT] ${summary}`, alert: { kind: "degraded", summary } };
  }

  if (input.radarFreshness?.status === "behind") {
    const r = input.radarFreshness;
    const summary = `radar payload is ${r.lagHours}h behind the newest completed ingest (threshold ${r.thresholdHours}h): ${r.reason}`;
    return { exitCode: 1, error: `[SOURCE-HEALTH-ALERT] ${summary}`, alert: { kind: "degraded", summary } };
  }

  // A window that holds only runs still in flight (status "running", finished_at null) is not "no data" and it is
  // certainly not healthy: the run is happening and the freshness question has not been judged yet. It goes ahead of the
  // freshness verdict because with no completed run there is nothing for freshness to be measured from, and a stale
  // per-source record is the one case that still outranks it, which is why the guard is here.
  if (health.status === "in_progress" && freshness.staleSources.length === 0) {
    const reason = String(health.reason || "a run is still in flight");
    return {
      exitCode: 2,
      notice: `source-health in progress: ${reason}`,
      error: `[SOURCE-HEALTH-UNAVAILABLE] ${reason}; per-source freshness has not been judged yet.`,
      alert: { kind: "unavailable", summary: `${reason}; per-source freshness has not been judged yet` },
    };
  }

  if (freshness.status === "degraded") {
    const summary = `per-source freshness degraded - ${freshnessParts(freshness)}`;
    return { exitCode: 1, error: `[SOURCE-HEALTH-ALERT] ${summary}`, alert: { kind: "degraded", summary } };
  }

  // The only two freshness states in which an amber verdict may pass: judged healthy, or deliberately not
  // configured. Anything else means the freshness question is still open, so it decides on its own terms below.
  const freshnessJudged = freshness.status === "healthy" || freshness.status === "not_configured";

  if (health.status === "incomplete") {
    const notice = `source-health incomplete: ${
      health.reason ?? "cycles did not complete"
    } - no shard failed; amber, the job passes.`;
    if (freshnessJudged) return { exitCode: 0, notice };
    return { exitCode: 2, notice, error: freshnessUnavailableError(freshness) };
  }

  if (health.status !== "healthy") {
    const reason = String(health.reason || health.status);
    return {
      exitCode: 2,
      error: `[SOURCE-HEALTH-UNAVAILABLE] ${reason}`,
      alert: { kind: "unavailable", summary: reason },
    };
  }

  if (freshness.status === "insufficient_evidence" || freshness.status === "invalid") {
    return { exitCode: 2, error: freshnessUnavailableError(freshness) };
  }

  return {
    exitCode: 0,
    notice: closedGapNotice,
    message:
      freshness.status === "healthy"
        ? `Source health is healthy; per-source freshness healthy for ${expected} configured source(s).`
        : "Source health is healthy.",
  };
}
