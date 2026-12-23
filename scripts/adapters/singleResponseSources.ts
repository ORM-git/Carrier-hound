/**
 * Sources whose board API returns every published job in one response.
 *
 * Why this exists (23 Dec 2026): completeness is the only verdict that authorizes the unseen expiry, and a read can
 * only be complete if it can show it saw the whole board - either the source reports a total that matches, or the
 * source is declared single-response and the one response mapped cleanly. The Python lane has declared that for ashby
 * and lever since fetch evidence was wired (scripts/scraper/fetch_evidence_live.py, SINGLE_RESPONSE_PROVIDERS); the TS
 * lane never declared it for anything, so the same ashby board was complete under one pipeline and `no_pages` under
 * the other. Ashby is 3,156 of the 3,168 boards whose reads can never be complete, which is why the twelve that could
 * were all Python rows.
 *
 * Included, each verified by reading the adapter: one request per board, no pagination, no client-side cap.
 *   - ashby: one GET of api.ashbyhq.com/posting-api/job-board/{token}, whole board in `jobs`
 *   - workable: one GET of apply.workable.com/api/v1/widget/accounts/{slug}?details=true, whole board
 *   - lever: one GET of the postings API (it also reports a total, so this changes nothing it did not already have;
 *     declared here so the two lanes agree on the same set)
 *
 * Deliberately NOT included, and this is the part that matters more:
 *   - remotive: its adapter requests `?limit=100`, so one response is a capped subset by construction. Declaring it
 *     would let the unseen rule expire rows the cap hid - the Rippling shape (124 live rows expired by a partial read).
 *   - remoteok, weworkremotely, teamtailor: listing feeds (JSON and RSS). A feed is a recent-items view of a board,
 *     not the board, and RSS feeds truncate. No live comparison has shown one carries the whole listing.
 *   - personio, breezy, recruitee, keka: single request as far as the code reads, but nobody has compared one response
 *     against the board it claims to describe. Unknown is not proof.
 *   - arbeitnow, icims: they paginate, so one response is explicitly not the whole board.
 */
export const SINGLE_RESPONSE_SOURCES: ReadonlySet<string> = new Set(["ashby", "lever", "workable"]);

/** True when this source's one response is the whole board. Unknown types are false: unproven is the safe verdict. */
export function isSingleResponseSource(type: string | null | undefined): boolean {
  return typeof type === "string" && SINGLE_RESPONSE_SOURCES.has(type.trim().toLowerCase());
}
