/**
 * How many rows of one page a single employer may hold.
 *
 * Measured 18 Dec on the live feed: page 1 of the unfiltered list carried 25 rows from 9 employers, and one employer
 * held 17 of them - its own per-city variants ("In-Home RBT/CBT - Tacoma, WA", "... - Puyallup, WA") inserted together
 * and therefore adjacent in a newest-first page. City-filtered pages were healthy (12-13 employers, top share 7-10), so
 * this is a first-page effect of the open feed, not a property of any employer: the employer holding it that hour was
 * not the one whose flood started the investigation.
 *
 * The cap is a COMPOSITION rule, not a filter. It never drops a row from the result set: it holds back the rows that
 * would exceed the per-employer allowance and lets them come back on the following page, where the same rule applies to
 * that page's own rows. Nothing is skipped, because the cursor is taken from the last row actually served - so the next
 * request starts at the first held-back row, not after it.
 *
 * Page 1 only. Deeper pages are reached by readers who are already narrowing or scrolling, and capping those risks
 * starving someone genuinely inside a narrow filter.
 */

export const PAGE_ONE_MAX_PER_EMPLOYER = 4;

export type EmployerKeyed = Record<string, unknown>;

/**
 * The employer a row belongs to, for the purposes of the cap.
 *
 * companyGroupId is what the feed already carries and what the 18 Dec measurement counted with; a row without one
 * falls back to its company name, and a row with neither is treated as its own employer so it can never be grouped
 * with a stranger.
 */
export function employerKeyOf(row: EmployerKeyed, index: number): string {
  const group = row.companyGroupId;
  if (typeof group === "string" && group.trim()) return `group:${group.trim()}`;
  const company = row.company;
  if (typeof company === "string" && company.trim()) return `company:${company.trim().toLowerCase()}`;
  return `row:${index}`;
}

export interface CappedPage<T> {
  /** The rows this page serves, in their original order. */
  rows: T[];
  /** The rows held back for a later page, in their original order. */
  held: T[];
  /** How many rows the cap held back. */
  heldCount: number;
}

/**
 * Serve at most `limit` rows, with no employer over `maxPerEmployer` of them.
 *
 * Rows keep their relative order: the walk is first-come, so the strongest row of each employer stays where the
 * ranking put it. A row beyond an employer's allowance is held, not dropped, and the caller must serve a later page
 * from the position of the last row it served.
 */
export function capPageComposition<T extends EmployerKeyed>(
  rows: readonly T[],
  limit: number,
  maxPerEmployer: number = PAGE_ONE_MAX_PER_EMPLOYER
): CappedPage<T> {
  const served: T[] = [];
  const held: T[] = [];
  const counts = new Map<string, number>();

  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    if (served.length >= limit) {
      held.push(row);
      continue;
    }
    const key = employerKeyOf(row, i);
    const used = counts.get(key) ?? 0;
    if (used >= maxPerEmployer) {
      held.push(row);
      continue;
    }
    counts.set(key, used + 1);
    served.push(row);
  }

  return { rows: served, held, heldCount: held.length };
}
