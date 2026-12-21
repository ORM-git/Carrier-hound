/**
 * Order a page by the number each row prints, so a page never contradicts its own cards.
 *
 * Row 1 (21 Dec): the dbPaging branch served the database's order and scored the rows afterwards, so a Free reader's
 * first page read 80, 73, 66, 49, 49, 80, 80, 80 (build 89b0218ad7aa, config-a, saved Country / Job type / Work model
 * filters). It was the only one of the three page branches that did not order by the number it prints: the relaxed pool
 * sorts by the raw score and the ranked path goes through orderPageRows.
 *
 * The rows are scored by the same function the wire formatter uses, at the same reference instant, so the order and the
 * numbers cannot disagree. A row with no number sorts last and keeps its read order rather than vanishing, and ties fall
 * back to recency and then to the read order, so the result is deterministic.
 */
export function orderByPrintedScore<T>(
  rows: T[],
  scoreOf: (row: T) => number | null,
  postedAtOf: (row: T) => string | null | undefined = (row: any) => row?.posted_at ?? row?.postedAt ?? null,
): T[] {
  if (rows.length < 2) return rows;
  const entries = rows.map((row, index) => ({ row, index, score: scoreOf(row), at: postedAtOf(row) ?? "" }));
  entries.sort((a, b) => {
    const as = typeof a.score === "number" && Number.isFinite(a.score) ? a.score : -1;
    const bs = typeof b.score === "number" && Number.isFinite(b.score) ? b.score : -1;
    if (as !== bs) return bs - as;
    if (a.at !== b.at) return a.at < b.at ? 1 : -1;
    return a.index - b.index;
  });
  return entries.map((entry) => entry.row);
}
