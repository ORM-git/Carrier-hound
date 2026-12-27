import { displaySumScore } from "@/lib/matcher/scoring";

/**
 * The one ordering rule for a page of feed rows, extracted so it can be tested on its own.
 *
 * Owner, 13 Dec: exact matches first, broader after, and inside a tier the row that prints the higher number comes
 * first. The score decides POSITION and nothing else - no row is dropped here for its score, so a row that scores
 * exactly 0 stays on the page, prints 0, and sorts last inside its tier.
 *
 * Rows beyond the window that can reach this page are not scored at all (`raw` and `displayed` stay null): scoring
 * every composed row would be a second full scoring pass on the request's hot path.
 */
export interface PageOrderEntry<T> {
  row: T;
  /** The row's position in the pool this page was taken from: the tie-break when there is no score to sort by. */
  index: number;
  tier: number;
  /** The score the row was ordered by, or null when it was not scored. */
  raw: number | null;
  /** The number the row prints, from the same raw score. Null only when the row was not scored. */
  displayed: number | null;
  /**
   * How many of the four score factors the row stated, when the caller can say (27 Dec 2026). Null when it cannot.
   * It breaks a tie between two rows at the same number and nothing else: the number stays the sort key.
   */
  stated: number | null;
}

export function orderPageRows<T extends { id?: unknown; posted_at?: string | null }>(
  rows: T[],
  opts: {
    rawScoreOf: (row: T) => number | null;
    tierOf: (row: T) => number;
    /** Index of the last row this page can serve (0-based), so the window matches the slice the caller will take. */
    pageTo: number;
    pageSize: number;
    /**
     * How many of the four score factors a row stated, when the caller has it (27 Dec 2026). Optional: a caller with no
     * breakdown passes nothing and the tie-break below does not fire, so no existing order changes.
     */
    statedFactorsOf?: (row: T) => number | null;
  },
): PageOrderEntry<T>[] {
  const scored = Math.max(0, opts.pageTo + 1 + opts.pageSize);
  const entries: PageOrderEntry<T>[] = rows.map((row, index) => {
    const raw = index < scored ? opts.rawScoreOf(row) : null;
    // Owner, 21 Dec (option (a)): the value a row prints is the sum of the parts its card shows, so the page cut and the
    // card are one arithmetic. The sort above stays on `raw`, which is monotone with this, so the order is unchanged.
    return { row, index, tier: opts.tierOf(row), raw, displayed: raw === null ? null : displaySumScore(raw), stated: raw === null || !opts.statedFactorsOf ? null : opts.statedFactorsOf(row) };
  });
  entries.sort((a, b) => {
    if (a.tier !== b.tier) return a.tier - b.tier;
    // A page with no profile to score with has no number to sort by, so the rows keep the order the pool gave them.
    // Without this, an unscored page would be re-ordered by a tie-break standing in for a number nobody printed, and
    // the tier split (a rule about the page, not about the number) would come with an invented order inside a tier.
    if (a.raw === null && b.raw === null) return a.index - b.index;
    const sa = a.raw ?? -1;
    const sb = b.raw ?? -1;
    if (sa !== sb) return sb - sa;
    // 27 Dec 2026: at the same number, a row whose score rests on fewer stated factors never outranks one that stated
    // all four. A tie-break only - the number above it is untouched, so the card still prints the number that ordered
    // the list. A row whose count is unknown (null) keeps its place rather than being sorted as though it were thin.
    if (a.stated !== null && b.stated !== null && a.stated !== b.stated) return b.stated - a.stated;
    const ap = a.row.posted_at ?? "";
    const bp = b.row.posted_at ?? "";
    if (ap !== bp) return ap < bp ? 1 : -1;
    return String(b.row.id ?? "").localeCompare(String(a.row.id ?? ""));
  });
  return entries;
}

/**
 * Newest-first, for the Most recent sort.
 *
 * Why it exists rather than "leave the array alone": the pool read has no ORDER BY that survives into the page's
 * array, so skipping the ranking for `newest` showed whatever order the pool happened to return. Live on 24 Dec,
 * Recommended and Most recent returned the same 25 rows in the same descending-score order, and the control looked
 * like it changed nothing. A sort that says "most recent" has to compare dates.
 *
 * A row with no date sorts last rather than first: an unknown date is not the newest thing in the list.
 */
export function compareByPostedAtDesc(
  a: { id?: unknown; postedAt?: string | null; posted_at?: string | null; created_at?: string | null },
  b: { id?: unknown; postedAt?: string | null; posted_at?: string | null; created_at?: string | null },
): number {
  const dateOf = (row: typeof a) => String(row.postedAt ?? row.posted_at ?? row.created_at ?? "");
  const ad = dateOf(a);
  const bd = dateOf(b);
  if (ad !== bd) {
    if (!ad) return 1;
    if (!bd) return -1;
    return ad < bd ? 1 : -1;
  }
  return String(b.id ?? "").localeCompare(String(a.id ?? ""));
}
