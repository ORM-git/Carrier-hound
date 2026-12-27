/**
 * Where a page past the strict pool is read from, and when the strict filters can be called exhausted.
 *
 * Owner, 14 Dec: "ek engineering catagory ke jobs jab tak khatam nhi hota he tab tak dikhate raho filters halki halki
 * loose karte hue" - keep showing the category he picked until it is genuinely finished, loosening the other filters
 * one at a time. The ladder already relaxes in that order (relaxationLadder.ts). What it did not have was a way to
 * tell "the pool ran out" apart from "the reader's filters ran out", and those are different things:
 *
 * RECOMMENDED_POOL_SIZE is the newest 1,000 rows that match the strict filters, so the pool is a CAP. Measured on the
 * deployed build (0cc2834) with `category=engineering`: pages 1-40 were engineering, page 41 was sales and marketing
 * with rung "role", and the pool's own oldest row was 11 Dec - engineering posted before 11 Dec existed the whole
 * time and was never asked for. Relaxing the category there is the exact failure the owner photographed, and it is
 * worse than a shorter list because the one thing he set is the one thing that gave way.
 *
 * So before any rung relaxes, the strict filters are continued by keyset from the pool's oldest row. This module is
 * the arithmetic of that read and the only test of whether it covered the page; the route does the query.
 *
 * Two states, not one:
 * - covered: the strict read filled the page. No rung runs. Nothing on the page is relaxed, so nothing on the page is
 *   marked, because the rows are exactly what the reader asked for.
 * - exhausted: the strict read came back with fewer rows than the page needed. That - an empty or short read past the
 *   last strict row - is the only evidence the filters are genuinely finished, and the ladder may step down.
 */

/** Rows a page past the pool needs, and the keyset window that reads them. */
export interface StrictContinuationWindow {
  /** Offset inside the strict continuation segment: rows this page needs that earlier pages already served. */
  from: number;
  /** How many rows to read, one of them a probe so `hasNextPage` is exact. */
  take: number;
  /** Rows this page still needs, before the probe. */
  need: number;
}

/**
 * The window for this page, or null when there is nothing to continue: the page is inside the pool, or the pool is
 * empty (no oldest row to anchor a keyset read on).
 */
export function strictContinuationWindow(input: { from: number; to: number; composed: number }): StrictContinuationWindow | null {
  const from = Math.max(0, Math.floor(input.from) || 0);
  const to = Math.max(0, Math.floor(input.to) || 0);
  const composed = Math.max(0, Math.floor(input.composed) || 0);
  if (composed === 0 || composed > to) return null;
  // A page can start before the pool ends and run past it; only the part after the pool is read from the segment.
  const need = to + 1 - Math.max(from, composed);
  if (need <= 0) return null;
  return { from: Math.max(0, from - composed), take: need + 1, need };
}

/** True when the strict read filled the page, so no rung may relax on this request. */
export function strictContinuationCovers(rowsRead: number, need: number): boolean {
  return need > 0 && rowsRead >= need;
}
