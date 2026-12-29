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
import type {
  BlockedBoardsReading,
  DegradedRunsReading,
  WatchdogReading,
  CronRunReading,
  SourceFreshnessResult,
  SourceHealthResult,
  SuccessGapResult,
} from "@/lib/observability/sourceHealth";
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
  /**
   * What the newest completed cycle lost to bot challenges (21 Dec). Absent keeps the previous behaviour exactly, so
   * a caller that has not been taught to read it cannot change the gate by omission.
   */
  blockedBoards?: BlockedBoardsReading;
  /**
   * What the cron jobs recorded about themselves (21 Dec). Absent keeps the previous behaviour exactly, so a caller that
   * has not been taught to read it cannot change the gate by omission.
   */
  cronRuns?: CronRunReading;
  /**
   * What the newest completed cycle recorded about the deadline watchdog (27 Dec 2026). Absent keeps the previous
   * behaviour exactly, like the two readings above it.
   */
  watchdog?: WatchdogReading;
  /**
   * What the window's completed runs recorded as degraded (29 Dec 2026). Absent keeps the previous behaviour exactly,
   * like the readings above it - a caller that has not been taught to read it cannot change the gate by omission.
   */
  degradedRuns?: DegradedRunsReading;
}

export interface SourceHealthGateDecision {
  exitCode: 0 | 1 | 2;
  /** Amber record, printed with ::notice::. Never a failure on its own. */
  notice?: string;
  /**
   * Visible, non-failing lines, printed with ::warning:: (agent decision, 28 Dec 2026).
   *
   * A refusal belongs here rather than in `notice` because a notice is easy to filter out: a reader looking at the
   * run's annotations and summary has to see that boards were turned away, or we stop counting them. A warning shows
   * in both and fails nothing, which is exactly the level - visible to a person, invisible to a gate.
   */
  warnings?: string[];
  /** The line the log shows when the gate fails. */
  error?: string;
  /** The alert to attempt. Absent means no alert is attempted at all. */
  alert?: { kind: SourceHealthAlertKind; summary: string };
  /** The line the log shows when the gate passes. */
  message?: string;
}

/** Names the cycle actually read when the newest completed one could not answer. Empty when it could. */
function fallbackNote(b: BlockedBoardsReading): string {
  const fb = b.fellBackFrom;
  if (!fb) return "";
  return (
    `; the ${fb.skippedCycles} newer completed cycle(s) carry no blocked count (newest: cycle ` +
    `${fb.cycleId ?? "standalone"}, finished ${fb.asOf}), so this count is that older cycle's, not the last fire's`
  );
}

/**
 * The line a degraded run produces. A warning, never a failure: a degradation sets no exit code on the run itself, so
 * making the gate red for it would report a working ingest as a broken one (agent decision, 29 Dec 2026).
 */
export const degradedRunsNotice = (d: DegradedRunsReading): string => {
  const named = d.features
    .slice(0, 5)
    .map(
      (f) =>
        `${f.feature} (${f.runs} run(s)${f.newestAt ? `, newest ${f.newestAt}` : ""}${f.reason ? `: ${f.reason}` : ""})`
    );
  const more = d.features.length > named.length ? ` and ${d.features.length - named.length} more` : "";
  return (
    `${d.runsWithDegradation} of ${d.runsExamined} completed ingest run(s) in the window recorded a degraded feature: ` +
    `${named.join("; ")}${more}. The run concludes green anyway - a degradation sets no exit code - so this warning ` +
    `is the only place a person sees it`
  );
};

export const blockedBoardsNotice = (b: BlockedBoardsReading): string => {
    const named = b.boards.slice(0, 8).map((board) => `${board.name} (${board.type}${board.reason ? `: ${board.reason}` : ""})`);
    const more = b.boards.length > named.length ? ` and ${b.boards.length - named.length} more` : "";
    // "the newest completed cycle" is only true when it is the one that answered. When the newest could not, the line
    // names the cycle it did read and how old that is, so the count is never read as a fact about the last fire.
    return (
      `${b.count} board(s) were turned away by a bot challenge in the newest completed cycle` +
      (named.length ? `: ${named.join(", ")}${more}` : "") +
      ` - they fetched nothing, and their rows age out while it lasts (cycle ${b.cycleId ?? "standalone"}, as of ${b.asOf})` +
      fallbackNote(b)
    );
  };

function freshnessParts(freshness: SourceFreshnessResult): string {
  return [
    freshness.staleSources.length
      ? `not visited inside the window: ${freshness.staleSources.map((s) => `${s.source} (last visited ${s.lastSuccessAt})`).join(", ")}`
      : "",
    freshness.neverSeenSources.length ? `never visited: ${freshness.neverSeenSources.join(", ")}` : "",
  ]
    .filter(Boolean)
    .join("; ");
}

function freshnessUnavailableError(freshness: SourceFreshnessResult): string {
  return (
    `[SOURCE-HEALTH-UNAVAILABLE] per-source freshness ${freshness.status}` +
    (freshness.insufficientEvidenceSources.length
      ? `: visit not proven for ${freshness.insufficientEvidenceSources.join(", ")}`
      : "")
  );
}

/**
 * Cron job types whose failure is maintenance, not judgement (27 Dec 2026).
 *
 * The retention cron rebuilds one bloated index a week and logs the outcome to `cron_run_logs` as
 * `reindex_maintenance`. Its own code treats a failure there as non-fatal - it writes the row and carries on, and the
 * workflow still concludes success. This gate read that row as a degradation and failed the verdict before it judged a
 * single board, so a weekly index rebuild turned the source-health check red every day from 20 Dec while the boards
 * the check exists to watch went unreported. A step the cron will not fail its own run for must not fail the
 * judgement: it is a notice, and the boards still speak.
 */
export const MAINTENANCE_JOB_TYPES: ReadonlySet<string> = new Set(["reindex_maintenance"]);

/**
 * Split a cron reading into the failures that judge the corpus and the ones that are housekeeping.
 *
 * Kept out of `evaluateCronRuns` on purpose: that reader reports what the table says, and this is a policy about what
 * the gate does with it. A reader that silently dropped rows would hide the fact from every other consumer.
 */
export function splitMaintenanceFailures(reading: CronRunReading | undefined): {
  pruned: CronRunReading | undefined;
  maintenance: { jobType: string; startedAt: string; error?: string }[];
} {
  if (!reading || reading.status !== "failed" || reading.failures.length === 0) return { pruned: reading, maintenance: [] };
  const maintenance = reading.failures.filter((f) => MAINTENANCE_JOB_TYPES.has(String(f.jobType)));
  if (maintenance.length === 0) return { pruned: reading, maintenance: [] };
  const rest = reading.failures.filter((f) => !MAINTENANCE_JOB_TYPES.has(String(f.jobType)));
  return { pruned: { ...reading, failures: rest, status: rest.length > 0 ? "failed" : "ok" }, maintenance };
}

/**
 * The gate's decision, with maintenance failures demoted to a notice.
 *
 * Everything else is unchanged: the same inputs, the same order of signals, the same alert. The only difference is
 * that a housekeeping failure can no longer stop the board judgement from running, and its notice is carried beside
 * whatever verdict the boards produced rather than instead of it.
 */
export function decideSourceHealthGate(input: SourceHealthGateInput): SourceHealthGateDecision {
  const { pruned, maintenance } = splitMaintenanceFailures(input.cronRuns);
  const decision = decideSourceHealthGateCore({ ...input, cronRuns: pruned });
  const notes: string[] = [];
  if (maintenance.length > 0) {
    notes.push(
      "maintenance sub-step failed, not a verdict: " +
        maintenance
          .map((m) => `${m.jobType} (started ${m.startedAt}${m.error ? `: ${m.error}` : ""})`)
          .join(", ") +
        " - the cron treats it as non-fatal, and the board judgement below still ran"
    );
  }
  // A bot challenge is a condition of the world, not a failure of our sweep (agent decision, 28 Dec 2026). A host that turns us
  // away is named, counted and reported - and it no longer fails the run on its own: a gate that is red for something
  // nobody on this side controls is always red, and an always-red gate carries no information. A real fault beside it
  // keeps its exit code; this only stops the challenge from being one.
  const warnings: string[] = [];
  if (input.blockedBoards?.status === "blocked") warnings.push(blockedBoardsNotice(input.blockedBoards));
  if (input.degradedRuns?.status === "present") warnings.push(degradedRunsNotice(input.degradedRuns));
  if (notes.length === 0 && warnings.length === 0) return decision;
  return {
    ...decision,
    notice: [...notes, decision.notice].filter(Boolean).join("; ") || undefined,
    warnings: warnings.length ? [...(decision.warnings ?? []), ...warnings] : decision.warnings,
  };
}

function decideSourceHealthGateCore(input: SourceHealthGateInput): SourceHealthGateDecision {
  const { health, freshness } = input;
  const expected = input.expectedSourceCount ?? 0;

  // A failing shard or a stale success is red, whatever freshness says. These two keep their own exit code and
  // their own alert: one signal must not swallow the other.
  if (health.status === "degraded") {
    const reason = String(health.reason ?? "degraded");
    return { exitCode: 1, error: `[SOURCE-HEALTH-ALERT] ${reason}`, alert: { kind: "degraded", summary: reason } };
  }

  // A gap that already opened and closed inside the window. The stale-success rule above measures the age of the
  // newest success at the moment this runs, which is a sample: a 23-hour outage that ended an hour ago reads healthy.
  if (input.successGaps?.status === "exceeded") {
    const g = input.successGaps;
    const summary = `no ingest cycle completed for ${g.maxGapHours}h (${g.from} to ${g.to}), threshold ${g.thresholdHours}h`;
    return { exitCode: 1, error: `[SOURCE-HEALTH-ALERT] ${summary}`, alert: { kind: "degraded", summary } };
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

  // Boards the newest completed cycle could not fetch (21 Dec). Rippling sat at zero for three days with this gate
  // green, because nothing read the count the run had already written. It ranks with the other red signals: a run
  // that lost 32 boards and a run that lost none are not the same evidence, and the row said so all along.
  // Two independent red signals, assembled rather than ranked: a cron job that failed and an ingest cycle that lost
  // boards are different problems, and the person reading the alert should not have to guess which one fired. Each
  // part is labelled with its source only when both are present, so a single signal reads exactly as it did before.
  const cronSummary = (c: CronRunReading): string =>
    `cron job(s) failed: ` +
    c.failures
      .map((f) => `${f.jobType} (started ${f.startedAt}${f.error ? `: ${f.error}` : ""})`)
      .join(", ") +
    (c.olderFailures.length
      ? `; superseded earlier failure(s): ${c.olderFailures.map((f) => `${f.jobType} at ${f.startedAt}`).join(", ")}`
      : "");

  // A run that needed the watchdog is not a clean visit (27 Dec 2026), and it is a definite defect rather than a
  // threshold question: the watchdog fires only when a source is still in flight past the deadline, and the run then
  // records itself as `warning`, which the health rule reads as a finished shard. Measured on 25 Dec: a board hung,
  // the row said warning, and every gate stayed green. One firing is enough to degrade, the way one bot challenge is.
  const watchdogSummary = (w: WatchdogReading): string => {
    const named = w.firings
      .slice(0, 8)
      .map((f) => {
        const source = f.sourceId ? `, ${f.sourceId} in flight` : "";
        const at = f.firedAt ? ` at ${f.firedAt}` : "";
        return `shard ${f.shardId}${source}${at}`;
      });
    const more = w.firings.length > named.length ? ` and ${w.firings.length - named.length} more` : "";
    return (
      `${w.firings.length} run(s) in the newest completed cycle needed the deadline watchdog: ${named.join("; ")}${more}` +
      ` - a source was still in flight past the deadline, and a run that needed the watchdog is not a clean visit` +
      ` (cycle ${w.cycleId ?? "standalone"})`
    );
  };

  const degradedParts: string[] = [];
  if (input.watchdog?.status === "fired") degradedParts.push(watchdogSummary(input.watchdog));
  if (input.cronRuns?.status === "failed") degradedParts.push(cronSummary(input.cronRuns));
  if (degradedParts.length > 0) {
    const summary =
      degradedParts.length === 1
        ? degradedParts[0]
        : degradedParts.map((part, i) => `${i === 0 ? "ingest: " : "cron: "}${part}`).join("; ");
    return { exitCode: 1, error: `[SOURCE-HEALTH-ALERT] ${summary}`, alert: { kind: "degraded", summary } };
  }

  // A cron row older than its own job's cadence, whatever its status (23 Dec). Not a failure - the failure branch above
  // has already had its chance, and a failure inside its cadence still degrades - and not a pass: a daily job whose
  // newest row is six days old reads `ok` today, which is the silent direction and the reason this state exists.
  if (input.cronRuns?.status === "stale") {
    const c = input.cronRuns;
    const named = c.staleJobTypes
      .map((s) => `${s.jobType} (newest ${s.newestAt}, ${s.status}, expected every ${Math.round(s.cadenceMinutes / 60)}h)`)
      .join(", ");
    const reason =
      `cron job(s) not run inside their cadence: ${named}` +
      (c.unknownCadenceJobTypes.length
        ? `; cadence unknown for ${c.unknownCadenceJobTypes.join(", ")}, judged by the window instead`
        : "");
    return {
      exitCode: 2,
      error: `[SOURCE-HEALTH-UNAVAILABLE] ${reason}`,
      alert: { kind: "unavailable", summary: reason },
    };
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

  if (health.status === "incomplete") {
    const reason = `source-health incomplete: ${health.reason ?? "cycles did not complete"} - no shard failed`;
    if (freshness.status === "healthy") return { exitCode: 0, notice: `${reason}; amber, the job passes.` };
    return { exitCode: 2, notice: `${reason}; per-source freshness was not judged.`, error: freshnessUnavailableError(freshness) };
  }

  if (health.status !== "healthy") {
    const reason = String(health.reason || health.status);
    return {
      exitCode: 2,
      error: `[SOURCE-HEALTH-UNAVAILABLE] ${reason}`,
      alert: { kind: "unavailable", summary: reason },
    };
  }

  if (freshness.status !== "healthy") return { exitCode: 2, error: freshnessUnavailableError(freshness) };

  // Everything else is green, but the newest cycle cannot say whether it lost boards. That is not a pass and it is not
  // a failure: it is stated, so nobody reads a green line as proof that every board contributed.
  // A cron table that cannot be read, or a window with no rows, is not a pass: it is stated, the way the blocked
  // branch states it. Silence would read as "the cron jobs are fine", which nothing here has established.
  if (input.cronRuns?.status === "unknown") {
    const c = input.cronRuns;
    return {
      exitCode: 0,
      notice:
        `cron run logs: unknown - ${c.reason ?? "no cron_run_logs row in the window"}` +
        `; this line is not evidence that the cron jobs ran.`,
      message: `Source health is healthy; cron run logs are unknown (${c.reason ?? "no row in the window"}).`,
    };
  }

  if (input.blockedBoards?.status === "unknown") {
    const b = input.blockedBoards;
    return {
      exitCode: 0,
      notice:
        `blocked boards: unknown - ${b.reason ?? "the newest completed cycle carries no blocked count"}` +
        ` (as of ${b.asOf}); this line is not evidence that every board contributed.` +
        (b.fellBackFrom
          ? ` No completed cycle in the window carried a blocked count (${b.fellBackFrom.skippedCycles} skipped, newest finished ${b.fellBackFrom.asOf}).`
          : ""),
      message:
        expected === 1
          ? "Source health is healthy; the configured source was visited inside the freshness window. Blocked boards are unknown for the newest cycle."
          : `Source health is healthy; all ${expected} configured sources were visited inside the freshness window. Blocked boards are unknown for the newest cycle.`,
    };
  }

  return {
    exitCode: 0,
    // Says what was proven: every configured source was scraped inside the window. It does not say the source is
    // working, and the wording must not imply it - a reader three weeks from now reads this line and nothing else.
    message:
      expected === 1
        ? "Source health is healthy; the configured source was visited inside the freshness window."
        : `Source health is healthy; all ${expected} configured sources were visited inside the freshness window.`,
  };
}

/**
 * The gate's verdict as a GitHub annotation.
 *
 * A plain stderr line is not an annotation: GitHub surfaces only workflow commands, so `console.error(reason)` landed
 * in a log nobody on the other side can open and the run page said "Process completed with exit code 1" and nothing
 * else (Source Health #48, red for fourteen hours on 22 Dec 2026 with no reason attached). The escapes are GitHub's
 * documented ones - a raw newline ends the command, so a multi-line reason would be cut to its first line.
 */
export function annotationError(message: string): string {
  const escaped = String(message).replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
  return `::error::${escaped}`;
}

/**
 * What kind of red this is, said in one line (owner, 27 Dec 2026).
 *
 * Source health was red for eight days because of nine boards and nothing in the run said so: the exit code was 1
 * either way, so a red with a retirement queue behind it read exactly like a red with a broken sweep behind it, and the
 * only way to tell was to open the log and read the annotations. That is the work this line removes.
 *
 * The rule is the owner's, and it is not a count of failures: named targets mean a work queue, no named targets mean a
 * fault. The names are the gate's own list - enabled targets that failed every attempt and are not in the baseline -
 * passed in rather than recomputed here, so this cannot claim a queue the gate did not find.
 *
 * It classifies the red and never clears it: the caller prints this as a notice and exits with the code the gate
 * already decided.
 */
export interface SourceHealthRedInput {
  exitCode: number;
  gateError?: string | null;
  deadTargetIds?: string[];
}

export interface SourceHealthRed {
  kind: "none" | "queue-only" | "fault" | "fault-and-queue";
  /** The one line to print. Empty when the run is green. */
  line: string;
}

export function classifySourceHealthRed(input: SourceHealthRedInput): SourceHealthRed {
  const ids = (input.deadTargetIds ?? []).map((id) => String(id).trim()).filter(Boolean);
  const fault = input.exitCode !== 0;
  if (!fault && ids.length === 0) return { kind: "none", line: "" };
  const queue =
    ids.length === 0
      ? "none - no enabled target failed every attempt in this window"
      : `${ids.length} enabled target${ids.length === 1 ? "" : "s"} failed every attempt and ${ids.length === 1 ? "is" : "are"} not in the baseline: ${ids.join(", ")}`;
  const why = input.gateError || `exit ${input.exitCode}`;
  if (fault && ids.length) {
    return {
      kind: "fault-and-queue",
      line: `[SOURCE-HEALTH-RED] fault and work queue: the sweep failed (${why}); work queue: ${queue}`,
    };
  }
  if (fault) {
    return {
      kind: "fault",
      line: `[SOURCE-HEALTH-RED] fault: the sweep failed (${why}); work queue: ${queue}. Nothing here is a board to retire.`,
    };
  }
  return {
    kind: "queue-only",
    line: `[SOURCE-HEALTH-QUEUE] ${queue}. The sweep itself passed; this is a retirement queue, not a fault.`,
  };
}
