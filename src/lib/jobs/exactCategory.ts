/**
 * The category a reader picked is the statement they made on the screen in front of them, so a row that is not in
 * that category never outranks one that is, whatever it scores.
 *
 * Owner, 13 Dec (his words on the screenshot): "agar me design ka kar rha hnu first design ka hi ana chyiye ye kya
 * engineering productivity agaya he". He picked Design & UX, and the list answered with engineering rows wearing a
 * score and a "Broader match" tag, some of them above the design rows.
 *
 * Owner, 14 Dec: roles are what the score is for; the category is what the list is asked to be. So the order is
 * exactness first, score second: the rows in the picked category keep the order they arrived in, and everything else
 * follows them, however well it scores. That also decides the two things a reader needs to see it happen - a visible
 * break between the groups, and no score on a row that is outside the category they asked for.
 *
 * This lives in one place because three surfaces compose that order (the recommended route, the search route and the
 * jobs page itself) and the defect has a way of being fixed on one of them.
 */

/** Lower-case, trimmed category key. Empty means "no category picked", which is not a filter. */
export function categoryKey(value: string | null | undefined): string {
  return String(value ?? "").trim().toLowerCase();
}

export interface CategorySplit<T> {
  /** Rows in the picked category, in the order they arrived. */
  exact: T[];
  /** Every other row, in the order it arrived. */
  relaxed: T[];
  /** Index of the first relaxed row in the combined list, or -1 when every row is exact. */
  firstRelaxedIndex: number;
}

/**
 * Splits rows into the picked category and everything else, preserving arrival order inside each group.
 * With no category picked, every row is exact and nothing moves.
 */
export function splitByExactCategory<T extends { category?: string | null }>(
  rows: readonly T[],
  selectedCategory: string | readonly string[] | null | undefined,
): CategorySplit<T> {
  // A saved pick is a SET of categories (the sheet saves several), so the effective category is a set everywhere:
  // one value from the URL filter is simply a set of one.
  const wanted = new Set(
    (Array.isArray(selectedCategory) ? selectedCategory : [selectedCategory])
      .map((c) => categoryKey(c as string))
      .filter((c) => c && c !== "all"),
  );
  if (wanted.size === 0) return { exact: [...rows], relaxed: [], firstRelaxedIndex: -1 };
  const exact: T[] = [];
  const relaxed: T[] = [];
  for (const row of rows) {
    if (wanted.has(categoryKey(row?.category))) exact.push(row);
    else relaxed.push(row);
  }
  return { exact, relaxed, firstRelaxedIndex: relaxed.length > 0 ? exact.length : -1 };
}

/** Exact-category rows first, then the rest, arrival order preserved inside each group. */
export function orderByExactCategory<T extends { category?: string | null }>(
  rows: readonly T[],
  selectedCategory: string | readonly string[] | null | undefined,
): T[] {
  const { exact, relaxed } = splitByExactCategory(rows, selectedCategory);
  return relaxed.length > 0 ? [...exact, ...relaxed] : [...exact];
}
