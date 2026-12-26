/**
 * The deepest bare `page=` the job list routes serve. A page number with no cursor is an OFFSET read, and an offset read
 * at depth is O(N) with a planner cliff rather than a smooth curve: measured on build 37ac41ba1, page 1500 served in db
 * 318ms while page 2500 and page 25000 never returned at all - 503, zero rows, `db;dur=0`, `app;dur=4300`, i.e. the
 * window closing on a read that was cancelled. The edge also moves (page 500 failed once and served twice inside the
 * same minute), so this bound sits with margin instead of at the measured cliff.
 *
 * Nothing a reader reaches is capped: the UI walks with `nextCursor`, and a request that carries a cursor is unaffected
 * however deep it goes. 100 pages is 2,500 rows in, which is where a page number stops being a way to read and starts
 * being a way to crawl.
 *
 * One constant for /api/jobs/search and /api/jobs/recommended, so the two routes cannot drift to different bounds.
 */
export const MAX_OFFSET_PAGE = 100;
