/**
 * Count mode for /api/jobs/search. Flag SEARCH_ESTIMATED_COUNT_ENABLED, default OFF (OFF = the old rule).
 *
 * Widened: with the flag ON, ALL filtered requests take the estimated count, indexed or not (exact counts took 5 to 11s on indexed filters too).
 * An exact count re-runs the whole filter plan over every active row. Filters with a supporting index
 * (category, country code, level/seniority, salary, date posted, remote scope) are cheap; the others are not
 * (job type is not a leading index column, work model and location text go through the jobs_public CASE on
 * location, company and source are text matches), and an exact count on them ran past the DB budget into a 503.
 * With the flag ON those requests take PostgREST's "estimated" count: exact below its max-rows threshold,
 * planner estimate above it. The page rows, order and cursor are the same either way.
 */
export const SEARCH_ESTIMATED_COUNT_FLAG = "SEARCH_ESTIMATED_COUNT_ENABLED";
export const searchEstimatedCountEnabled = (v: string | undefined | null): boolean => v === "true";

export interface SearchFilterFlags {
  hasActiveFilter: boolean;
  eligibilityActive: boolean;
  hasQuery: boolean;
  /** job type, work model, location text, company, source type, experience/years, excluded skills. */
  hasUnindexedFilter: boolean;
}

export function searchCountMode(f: SearchFilterFlags, estimatedCountOn: boolean): "exact" | "estimated" {
  const old = f.hasActiveFilter && !f.eligibilityActive && !f.hasQuery;
  if (!old) return "estimated";
  // Owner/parent order 7 Dec: with the flag ON every filtered request takes the estimated count (not only unindexed ones).
  return estimatedCountOn ? "estimated" : "exact";
}
