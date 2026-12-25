/**
 * How many pool rows a reader with NO RESUME needs (24 Dec).
 *
 * The order these readers get is recency, not a score: `sharedDisplayScore` returns null when there are no resume signals,
 * so every row ties and the feed is the newest rows matching the filters. That order is the same for every reader with the
 * same filters, so it can be cut in the query instead of moved to the worker - which is what a cold first-time visit paid
 * for: 500 rows transferred to build a 25-row page, measured at 4.85-6.10s on 24 Dec.
 *
 * The number is the route's own answer to "how many candidates a capped page needs", not a guess: the page is 25 rows, the
 * per-company cap keeps 3 per employer, and the cursor path's own backfill reads 2 x need per round for up to 3 rounds -
 * 150. A ranked reader keeps the full pool, because their order is theirs alone and cannot be cut in SQL without
 * reimplementing the scorer per request.
 *
 * The test seam exists because a fixture-replay suite records the exact bytes of each PostgREST request: a read that asks
 * for 150 rows instead of the whole pool no longer matches recordings made before the cut, and the fixture is evidence of
 * what the server was asked rather than something to edit. A suite that pins this off keeps that evidence valid until it is
 * re-recorded - the same rule, and the same shape, as `__setFeedNoCountForTests` in src/lib/jobs/feedNoCount.ts.
 */

export const NO_RESUME_POOL_ROWS_DEFAULT = 150;

let overrideForTests: number | null = null;

/** The row count a no-resume pool read should ask for. */
export function noResumePoolRows(): number {
  return overrideForTests ?? NO_RESUME_POOL_ROWS_DEFAULT;
}

/** Test seam: pin the read to a different count so recordings made against it still match. Not a production switch. */
export function __setNoResumePoolRowsForTests(value: number | null): void {
  overrideForTests = value;
}
