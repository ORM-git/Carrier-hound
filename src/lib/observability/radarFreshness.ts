/**
 * Radar freshness: is the site serving counts as new as the data behind them?
 *
 * The radar payload's `header.dataAsOf` is set from the newest completed `ingest_runs` row, and only a refresh run
 * writes it. So two different things can make the globe stale: ingest stops (covered by the success-gap check), or the
 * refresh stops picking up what ingest finished. The second one leaves a perfectly healthy ingest pipeline and a globe
 * showing yesterday, and nothing in the repo watched it.
 *
 * The measurement reads the LIVE payload rather than the refresh workflow's run history, because a run that completes
 * and writes nothing looks identical to one that worked in the history, and completely different in the payload. It is
 * the only check here that reads what the site is actually serving.
 *
 * Signal 1 in the original design - the largest gap between successful refresh runs, read through the Actions API -
 * was dropped deliberately: if the refresh stops while ingest keeps running, this check fires; if both stop, the
 * ingest success-gap check fires. The gap check would only ever add a redundant failure, at the price of an
 * `actions: read` permission in a workflow file.
 */

export interface RadarFreshnessInput {
  /** `header.dataAsOf` from the live /api/radar payload, as served. */
  payloadDataAsOf: string | null | undefined;
  /** finished_at of the newest completed ingest cycle, the thing dataAsOf is supposed to track. */
  newestIngestFinishedAt: string | null | undefined;
  /** Reference time. */
  now: string | Date;
  /** How far the payload may lag the newest completed ingest before this is a failure. */
  maxLagHours: number;
}

export interface RadarFreshnessResult {
  /**
   * `missing` is its own verdict on purpose. `behind` means a measured lag past the threshold; `insufficient` means
   * there was nothing to judge. A payload that answers with no `dataAsOf` while ingest is completing normally is
   * neither: it is a live site making no freshness claim at all, which is a failure of the same kind as being behind
   * and was previously indistinguishable from "nothing to judge" - so the check could not fire on it.
   */
  status: "ok" | "behind" | "missing" | "insufficient";
  /** newestIngestFinishedAt - payloadDataAsOf, in hours, one decimal. Null when it cannot be measured. */
  lagHours: number | null;
  thresholdHours: number;
  reason?: string;
}

/**
 * How far the payload may sit ahead of the newest ingest before it is treated as unjudgeable. Clock skew and fixture
 * ordering live well inside this; a payload actually ahead of its data does not.
 */
export const AHEAD_TOLERANCE_MS = 60_000;

const parse = (v: string | null | undefined): number | null => {
  if (!v) return null;
  const ms = Date.parse(v);
  return Number.isFinite(ms) ? ms : null;
};

export function evaluateRadarFreshness(input: RadarFreshnessInput): RadarFreshnessResult {
  const thresholdHours = input.maxLagHours;
  const payloadAt = parse(input.payloadDataAsOf);
  const ingestAt = parse(input.newestIngestFinishedAt);

  if (payloadAt === null && ingestAt !== null) {
    // The payload answered with no data timestamp. That is a failure when ingest is completing normally - the site is
    // serving counts while declining to say when they are from - and it is not a failure when ingest itself has gone
    // quiet, because then the ingest gap check owns the outage and this one has nothing to add. `dataAsOf` is null by
    // design in that state (radarAggregate builds it from the newest completed ingest, and there is none).
    const nowAt = input.now instanceof Date ? input.now.getTime() : parse(input.now) ?? Date.now();
    const sinceIngestHours = Math.max(0, (nowAt - ingestAt) / 3600000);
    if (sinceIngestHours <= thresholdHours) {
      return {
        status: "missing",
        lagHours: null,
        thresholdHours,
        reason: `the live payload carries no dataAsOf while an ingest completed ${Math.round(sinceIngestHours * 10) / 10}h ago (${input.newestIngestFinishedAt})`,
      };
    }
    return {
      status: "insufficient",
      lagHours: null,
      thresholdHours,
      reason: "the live payload carries no readable dataAsOf, and no ingest completed inside the threshold to compare against",
    };
  }

  if (payloadAt === null || ingestAt === null) {
    return {
      status: "insufficient",
      lagHours: null,
      thresholdHours,
      reason: !payloadAt ? "the live payload carries no readable dataAsOf" : "no completed ingest cycle to compare against",
    };
  }

  // The payload ahead of the newest ingest cannot happen through this path, but a clock or a stale cached payload can
  // produce it. Treat it as nothing to judge rather than as healthy: a negative lag is not evidence of freshness.
  //
  // Within a minute it is not a clock difference worth judging: the payload and the ingest rows are written by
  // different processes, and a fixture that derives both from `now` produces a sub-second ordering that means
  // nothing. That tolerance is also what stopped this check from flapping in CI - a fixture one millisecond apart
  // read as "ahead" on a cold runner and as "ok" on a warm laptop.
  if (payloadAt - ingestAt > AHEAD_TOLERANCE_MS) {
    return {
      status: "insufficient",
      lagHours: null,
      thresholdHours,
      reason: `payload dataAsOf (${input.payloadDataAsOf}) is ahead of the newest completed ingest (${input.newestIngestFinishedAt})`,
    };
  }

  // Clamped at zero: inside the tolerance above the difference can be a few milliseconds negative, and -0 in a
  // JSON payload reads as a bug to whoever finds it.
  const lagHours = Math.max(0, Math.round(((ingestAt - payloadAt) / 3600000) * 10) / 10);
  return {
    status: lagHours > thresholdHours ? "behind" : "ok",
    lagHours,
    thresholdHours,
    reason:
      lagHours > thresholdHours
        ? `the site is serving data from ${input.payloadDataAsOf} while a shard completed at ${input.newestIngestFinishedAt}`
        : undefined,
  };
}
