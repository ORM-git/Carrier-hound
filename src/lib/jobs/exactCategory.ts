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

import { resolveCategorySlug } from "@/lib/taxonomy";
import { SPECIAL_CATEGORY_KEYS } from "@/lib/jobs/categoryParam";

/** Lower-case, trimmed category key. Empty means "no category picked", which is not a filter. */
export function categoryKey(value: string | null | undefined): string {
  return String(value ?? "").trim().toLowerCase();
}

/**
 * The category values a surface's own value names, as the keys the rows carry.
 *
 * The filter UI submits canonical slugs ("design"), but a URL can arrive carrying the chip's display name slugified
 * ("marketing-and-growth" for "Marketing & Growth"), the display name itself, or a taxonomy alias ("seo"). The route
 * resolves all of those before it queries; the page used to compare the raw value, so a list the server had ordered
 * correctly was re-split against a value no row carries - every row landed past the boundary and the page drew "MORE
 * JOBS OUTSIDE <CATEGORY>" above row 1.
 *
 * The value as given stays first: "engineering" is both a submitted chip value and an alias of the `software` slug, and
 * rows are stored under the former, so resolving to the canonical alone would empty the engineering list. Both names
 * of the same pick count, which is exactly the pair the route's own predicate accepts (categoryFilterSpec starts from
 * `[slug, canonical]`).
 *
 * A special key (trending, tech, internships, remote, fresher) is not a category at all - the route gives each its own
 * predicate - so it never becomes a category filter here. Empty means "no category picked".
 */
export function resolvedCategoryKeys(value: string | null | undefined): string[] {
  const key = categoryKey(value);
  // "all" is the filter's own word for "no category picked", not a category value.
  if (!key || key === "all" || SPECIAL_CATEGORY_KEYS.has(key)) return [];
  const canonical = resolveCategorySlug(key);
  return canonical && canonical !== key ? [key, canonical] : [key];
}

/** The one value that names this pick: the canonical slug when the taxonomy knows the value, else the value itself. */
export function resolvedCategoryKey(value: string | null | undefined): string {
  const keys = resolvedCategoryKeys(value);
  return keys.length > 0 ? keys[keys.length - 1] : "";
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
 * Whether one row belongs to the category the reader picked.
 *
 * A row that carries `categoryMatch` was judged by the route with the same spec its query used, so that answer wins:
 * a bridged chip (cyber-security, mobile-dev) is answered entirely by title terms, and its rows are stored devops or
 * engineering, so no string comparison can tell they belong. A row without the field falls back to the value the pick
 * resolves to, which is what every other surface still has.
 */
export function isExactCategoryRow(
  row: { category?: string | null; categoryMatch?: boolean | null },
  selectedCategory: string | null | undefined,
): boolean {
  if (typeof row?.categoryMatch === "boolean") return row.categoryMatch;
  const wanted = new Set(resolvedCategoryKeys(selectedCategory));
  return wanted.size === 0 ? true : wanted.has(categoryKey(row?.category));
}

/**
 * Splits rows into the picked category and everything else, preserving arrival order inside each group.
 * With no category picked, every row is exact and nothing moves.
 */
export function splitByExactCategory<T extends { category?: string | null }>(
  rows: readonly T[],
  selectedCategory: string | null | undefined,
): CategorySplit<T> {
  const wanted = new Set(resolvedCategoryKeys(selectedCategory));
  if (wanted.size === 0) return { exact: [...rows], relaxed: [], firstRelaxedIndex: -1 };
  const exact: T[] = [];
  const relaxed: T[] = [];
  for (const row of rows) {
    if (isExactCategoryRow(row, selectedCategory)) exact.push(row);
    else relaxed.push(row);
  }
  return { exact, relaxed, firstRelaxedIndex: relaxed.length > 0 ? exact.length : -1 };
}

/** Exact-category rows first, then the rest, arrival order preserved inside each group. */
export function orderByExactCategory<T extends { category?: string | null }>(
  rows: readonly T[],
  selectedCategory: string | null | undefined,
): T[] {
  const { exact, relaxed } = splitByExactCategory(rows, selectedCategory);
  return relaxed.length > 0 ? [...exact, ...relaxed] : [...exact];
}
