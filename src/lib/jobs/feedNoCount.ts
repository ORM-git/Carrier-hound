/**
 * FEED_NO_COUNT (architect A6): the list reads stop asking Postgres for a total.
 *
 * Measured 10 Dec on the production database: the page query at LIMIT 26 with the existing expression index costs
 * 19.72, while the count over the same predicate ran 48-54s on the salary filter and was still running at 108s on a
 * mid-range threshold - is_active and source_type are in no index, so every matching row costs a heap fetch. The
 * count is the whole of the 503, not the predicate, so the fix is to stop asking.
 *
 * With this on: a list read asks for pageSize + 1 rows, returns pageSize, derives hasNextPage from the extra row, and
 * answers totalCount: null. Null, never 0: zero means "we counted and there are none", null means "not counted".
 *
 * Deliberately a code default and not an environment variable. Flipping it is a one-line PR merged after QA has
 * measured the flag-on build, not a dashboard change.
 */
export const FEED_NO_COUNT_DEFAULT = false;

let testOverride: boolean | null = null;

/** Read by the list paths. */
export function feedNoCountEnabled(): boolean {
  return testOverride ?? FEED_NO_COUNT_DEFAULT;
}

/** Tests only: force the flag on or off, or pass null to go back to the code default. */
export function __setFeedNoCountForTests(value: boolean | null): void {
  testOverride = value;
}
