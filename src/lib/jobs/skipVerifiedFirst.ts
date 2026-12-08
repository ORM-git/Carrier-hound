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
 * verified-first page keeps the old query. Never applies to keyword (multi-word) queries, excluded skills, industry,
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
  /** The decoded cursor in use, if any. `verified` undefined = a 2-part cursor. */
  cursor: { verified?: boolean | null } | null | undefined;
  page: number;
  hasCursorParam: boolean;
}

export function shouldSkipVerifiedFirst(i: SkipVerifiedFirstInput): boolean {
  if (!i.flagOn || i.sortBy !== "match" || i.isMultiWord || !i.hasUnindexedFilter || i.excludedSkills || i.industryActive || i.stableSessionActive) return false;
  if (i.cursor) return i.cursor.verified === undefined;
  // No cursor: only a genuine first page. A page > 1 without a cursor is the legacy offset path and keeps its order.
  return i.page <= 1 && !i.hasCursorParam;
}
