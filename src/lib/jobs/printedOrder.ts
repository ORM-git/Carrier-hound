/**
 * The page in the order of the number each card prints (owner, 25 Dec 2026: feed order "PAGE re-sort now, stored later").
 *
 * The feed orders its pool by the score of each row as the pool read it, before the posting body is read; the body is
 * read for the page's rows only, and the number a card prints is scored on it. So a page could print 54 above 82. This
 * re-sorts the served page by the printed number, and nothing else:
 *
 * - only WITHIN runs of consecutive rows that share a run key (the route keys on exact-category match and tier), so a
 *   row never crosses the boundaries the route already decided: a relaxed row never lifts above an exact one, a row
 *   from another category never above the category the reader picked;
 * - stably: rows that print the same number, or no number, keep the order the route served them in;
 * - on the wire order only: the route's cursors read its own page array, not this one, so the next page is the page it
 *   would have been.
 * Accepted gap until stored ordering lands: page 2's top row can still outscore page 1's bottom row.
 */
export function orderRunsByPrintedNumber<T>(
  rows: readonly T[],
  runKeyOf: (row: T) => string,
  printedOf: (row: T) => number | null,
): T[] {
  const out: T[] = [];
  let i = 0;
  while (i < rows.length) {
    const key = runKeyOf(rows[i]);
    let j = i + 1;
    while (j < rows.length && runKeyOf(rows[j]) === key) j += 1;
    const run = rows.slice(i, j).map((row, index) => ({ row, index, printed: printedOf(row) }));
    run.sort((a, b) => {
      const ap = typeof a.printed === "number" && Number.isFinite(a.printed) ? a.printed : null;
      const bp = typeof b.printed === "number" && Number.isFinite(b.printed) ? b.printed : null;
      if (ap !== null && bp !== null && ap !== bp) return bp - ap;
      if (ap !== null && bp === null) return -1;
      if (ap === null && bp !== null) return 1;
      return a.index - b.index;
    });
    for (const entry of run) out.push(entry.row);
    i = j;
  }
  return out;
}
