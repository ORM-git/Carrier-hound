/**
 * Diversify the ORDER, not the page.
 *
 * One company posting nineteen jobs used to fill nineteen of the fifty rows on page one. The old fix capped a page at
 * three rows per company and moved the rest to the end of that page, which broke the page's order - the row the reader
 * saw at position 18 belonged at position 1 - and once the page became a keyset slice, a row moved past the cursor was
 * simply unreachable.
 *
 * The cap belongs in the ordering instead. Rank every row by its position inside its own company, sort by that rank
 * first and keep the incoming order inside each rank: a company's fourth job then sorts below every other company's
 * first job, so it is on a later page by construction. Nothing is deferred, nothing is dropped, and the cursor stays a
 * plain keyset over a total order.
 *
 * Pure and stable: rows keep their incoming order inside a rank, so the route's own sort (date, or verified then date)
 * is the tiebreak, and the caller decides how wide a pool to rank.
 */
export function rankByCompany<T extends { id?: string | null; company_id?: string | null }>(rows: T[]): T[] {
  const seen = new Map<string, number>();
  const ranked = rows.map((row, index) => {
    const key = companyKey(row, index);
    const count = seen.get(key) ?? 0;
    seen.set(key, count + 1);
    return { row, index, rank: count + 1 };
  });
  ranked.sort((a, b) => a.rank - b.rank || a.index - b.index);
  return ranked.map((entry) => entry.row);
}

/**
 * A row's company. A row with no company_id gets its own partition rather than sharing one with every other
 * company-less row: sharing would rank them all after the third and bury the rest (2,619 such rows in a 90-day
 * engineering pool), which is the same silent loss the cap had.
 */
function companyKey(row: { id?: string | null; company_id?: string | null }, index: number): string {
  const companyId = String(row.company_id ?? "").trim().toLowerCase();
  if (companyId) return `company:${companyId}`;
  const id = String(row.id ?? "").trim();
  return id ? `row:${id}` : `index:${index}`;
}
