/**
 * Proactive "date order, then verified first inside the window" for slow filter shapes (Load agent win b).
 * Flag SEARCH_SKIP_VERIFIED_FIRST_ENABLED (server, strict "true", default OFF).
 *
 * Why: the match sort orders by verified desc, posted_at desc, id desc. With an unindexed ILIKE filter
 * (job type, work model, location text, company, source, experience) Postgres cannot use the posted_at order and
 * pays a ~15 s statement timeout before the existing timeout-only fallback re-runs the query in date order (2.4 s).
 * With the flag ON that shape goes straight to the date-order query and puts verified rows first inside the returned
 * window in app code (the same code the timeout fallback uses).
 *
 * What can differ: the window is the newest rows that match, verified-first inside it, instead of ALL verified
 * matches first. A verified row older than the window is no longer pulled to the top of page 1. Cursors issued in
 * this mode are 2-part (date, id), so a cursor with no verified key continues in the same mode; a 3-part cursor from a
 * verified-first page keeps the old query. A rung cursor from this mode is 4-part and says `date` in its third slot,
 * so it continues in this mode too. Never applies to keyword (multi-word) queries, excluded skills, industry,
 * other sorts, the offset-pagination fallback, or a request with stable pagination (session key) active.
 */
export const SEARCH_SKIP_VERIFIED_FIRST_FLAG = "SEARCH_SKIP_VERIFIED_FIRST_ENABLED";
export const searchSkipVerifiedFirstEnabled = (v: string | undefined | null): boolean => v === "true";

export interface SkipVerifiedFirstInput {
  flagOn: boolean;
  sortBy: string;
  isMultiWord: boolean;
  hasUnindexedFilter: boolean;
  excludedSkills: boolean;
  industryActive: boolean;
  /** Stable-pagination session key active (SEARCH_STABLE_PAGINATION_ENABLED + secret): session pages emit 3-part handover cursors, so skip mode stays off. */
  stableSessionActive?: boolean;
  /** The decoded cursor in use, if any. `verified` undefined = a 2-part cursor; `dateOrder` = a cursor that says its page was in date order. */
  cursor: { verified?: boolean | null; dateOrder?: boolean } | null | undefined;
  page: number;
  hasCursorParam: boolean;
}

export function shouldSkipVerifiedFirst(i: SkipVerifiedFirstInput): boolean {
  if (!i.flagOn || i.sortBy !== "match" || i.isMultiWord || !i.hasUnindexedFilter || i.excludedSkills || i.industryActive || i.stableSessionActive) return false;
  // A cursor that says it was minted in date order continues in date order even when it also carries a rung, which
  // makes it 3-part. Reading only the 2-part shape as date order is what flipped a relaxed page's walk into the
  // verified-first query at hop 2: the anchor row's verified was true but its cursor said null, the null arm of the
  // keyset predicate admits every row, and the anchor was lost (measured live 22 Dec, `location=Kohima`).
  if (i.cursor) return i.cursor.dateOrder === true || i.cursor.verified === undefined;
  // No cursor: only a genuine first page. A page > 1 without a cursor is the legacy offset path and keeps its order.
  return i.page <= 1 && !i.hasCursorParam;
}
