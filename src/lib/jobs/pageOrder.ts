import { clampMatchScore, remapMatchScore } from "@/lib/matcher/scoring";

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
  tier: number;
  /** The score the row was ordered by, or null when it was not scored. */
  raw: number | null;
  /** The number the row prints, from the same raw score. Null only when the row was not scored. */
  displayed: number | null;
}

export function orderPageRows<T extends { id?: unknown; posted_at?: string | null }>(
  rows: T[],
  opts: {
    rawScoreOf: (row: T) => number | null;
    tierOf: (row: T) => number;
    /** Index of the last row this page can serve (0-based), so the window matches the slice the caller will take. */
    pageTo: number;
    pageSize: number;
  },
): PageOrderEntry<T>[] {
  const scored = Math.max(0, opts.pageTo + 1 + opts.pageSize);
  const entries: PageOrderEntry<T>[] = rows.map((row, index) => {
    const raw = index < scored ? opts.rawScoreOf(row) : null;
    return { row, tier: opts.tierOf(row), raw, displayed: raw === null ? null : clampMatchScore(remapMatchScore(raw)) };
  });
  entries.sort((a, b) => {
    if (a.tier !== b.tier) return a.tier - b.tier;
    const sa = a.raw ?? -1;
    const sb = b.raw ?? -1;
    if (sa !== sb) return sb - sa;
    const ap = a.row.posted_at ?? "";
    const bp = b.row.posted_at ?? "";
    if (ap !== bp) return ap < bp ? 1 : -1;
    return String(b.row.id ?? "").localeCompare(String(a.row.id ?? ""));
  });
  return entries;
}
