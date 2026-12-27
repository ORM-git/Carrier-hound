/**
 * Two-pass page fetch for slow sparse filter shapes (guest/search combo 4: country IN + full-time + remote,
 * ~399 matches in ~489k rows, 503 at ~31 s even with SEARCH_SKIP_VERIFIED_FIRST_ENABLED on).
 * Flag SEARCH_ID_FIRST_PAGE_ENABLED (server, strict "true", default OFF).
 *
 * Why: the page query selects 26 columns but the covering index has 9, so on sparse shapes Postgres scans the
 * (posted_at, id) index and pays a heap fetch per candidate (~31k fetches measured), blowing the 15 s statement
 * timeout. With the flag ON the route first runs the SAME filtered/ordered query selecting only `id` (index-only
 * scan, no heap fetches), then fetches the page's rows by id with the full column list and re-sorts them into the
 * id order (the orderSurvivors pattern the session-page path already uses).
 *
 * What stays identical: the rows, their order, the cursor, hasNextPage and the count. What changes: two queries
 * instead of one (the second is a primary-key IN lookup of at most pageSize+1 rows). Never applies to multi-word
 * keyword queries (they re-rank in app code), the excluded-skills/industry RPC paths, stable-pagination session
 * pages (already an id fetch), or the eligibility-windowed branch.
 */
export const SEARCH_ID_FIRST_PAGE_FLAG = "SEARCH_ID_FIRST_PAGE_ENABLED";
export const searchIdFirstPageEnabled = (v: string | undefined | null): boolean => v === "true";
