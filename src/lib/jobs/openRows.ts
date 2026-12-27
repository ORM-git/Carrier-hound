/**
 * How many of the demo's cards are open while the tour runs.
 *
 * Owner, 18 Dec 2026 (app chat): "Jo catagory pick karega uska 5 jobs okk" - the five belong to the category the
 * reader picked, not five from every category on one page - and on the demo "dummy score ke sath jobs dikha dena
 * niche ka score b masked kardena", so the rows below the five are masked along with their scores.
 *
 * Owner, 19 Dec 2026, reversing the boundary this comment used to draw: the feed opens the same five for a signed-in
 * reader who has not paid - "unhe har jobs me but starting ka 5 blur nhi hona chyiye uska sara details dikhana chyiye"
 * - so the number is shared again, deliberately, and the two surfaces read it from here rather than keeping two
 * copies. The gate is still the route's: the recommended route opens these five for a signed-in, non-Pro reader on
 * page one and nothing else, and every row past them is masked server-side.
 */
export const OPEN_ROWS_PER_CATEGORY = 5;

/**
 * Which rows of a page are the reader's open rows.
 *
 * One rule, one place, for every path that can serve a Free reader a page: the first OPEN_ROWS_PER_CATEGORY rows of
 * page one, in the order that page serves them. The ranked page and the deadline fallback both call this, so the two
 * cannot drift - and the fallback cannot serve a page of cards with no open row at all. That happened live on 19 Dec:
 * a signed-in Free reader whose feed took the deadline fallback saw every card masked, because that path had no
 * open-row logic of its own. `compare` is the reader's order when the caller has one; without it the rows are used in
 * the order they will be served.
 */
export function openRowIdsForPage<T extends { id: unknown }>(
  rows: T[],
  options: {
    enabled: boolean;
    page: number;
    compare?: (a: T, b: T) => number;
    /**
     * The role a row belongs to, when the caller wants five open ROLES rather than five open rows. Two rows with the
     * same key render as one card, so opening both spends one of the five on a card the reader never sees twice.
     */
    roleKey?: (row: T) => string;
  }
): string[] {
  if (!options.enabled || options.page !== 1) return [];
  const ordered = options.compare ? [...rows].sort(options.compare) : [...rows];
  // Owner, 19 Dec (via main): five open rows do not guarantee five open cards. The page folds one card per role -
  // employer group plus normalised title - so two of the server's five falling in the same role render as one card and
  // the reader sees four. Measured live: five opened, four drawn, the dropped pair being Insightec "Clinical
  // Application Specialist" twice. With a roleKey the five are the first row of each of five distinct roles, so the
  // fold cannot reduce them; the fold's own carry-through (listedCardRows) stays as the belt.
  if (!options.roleKey) return ordered.slice(0, OPEN_ROWS_PER_CATEGORY).map((row) => String(row.id));
  const taken = new Set<string>();
  const ids: string[] = [];
  for (const row of ordered) {
    const key = options.roleKey(row);
    if (taken.has(key)) continue;
    taken.add(key);
    ids.push(String(row.id));
    if (ids.length === OPEN_ROWS_PER_CATEGORY) break;
  }
  return ids;
}

/**
 * The open rows are the first rows a reader sees.
 *
 * Owner, 19 Dec 2026: "starting ka 5 blur nhi hona chyiye" - a statement about what is on screen, not about which ids
 * the route happened to open. The route opens the first five of PAGE ONE in its own order; the page then sorts the
 * merged multi-page list with compareByRecommendedRanking, caps it per company and orders it by category, and any of
 * those can lift a masked row from a later page above an open one. A Back navigation does the same thing from the other
 * side: the restored snapshot carries the masks it was saved with, so a row saved masked stays above rows the current
 * session opened. Measured on a467bcb5 (main, 19 Dec): a 75-row list showed three masked rows above the open five,
 * while the same reader's 25-row list showed them first.
 *
 * This is the invariant, applied last: open rows above masked ones, each group keeping the order it already had. It
 * reorders only. A masked row has no values to show - the server withheld them - so nothing here can unmask anything,
 * and a list with no open rows, or one where everything is open, comes back untouched and unchanged by identity.
 */
// The constraint is `boolean | null`, not `boolean`: LiveJob carries `comp_masked: boolean | null` (service.ts:126,
// scoring.ts:215), so a narrower constraint makes LiveJob fail to satisfy T, T collapses to the constraint, the return
// type loses the row fields and every call site rejects it. The runtime test below is still `=== false`, so null and
// undefined stay masked - only an explicit false is open, which is what the doc comment above promises.
export function openRowsFirst<T extends { comp_masked?: boolean | null }>(rows: T[]): T[] {
  const open: T[] = [];
  const masked: T[] = [];
  for (const row of rows) {
    if (row?.comp_masked === false) open.push(row);
    else masked.push(row);
  }
  // Nothing to move: a Pro reader's list is all open, a guest's is all masked, and returning the same array keeps the
  // memo below from re-rendering a list that did not change.
  if (open.length === 0 || masked.length === 0) return rows;
  return [...open, ...masked];
}

/**
 * The invariant, applied at the boundary of a feed page.
 *
 * For a signed-in Free reader exactly OPEN_ROWS_PER_CATEGORY rows of page one may be open and every other row must be
 * masked - whatever the builder did, whatever a cache held, and whether or not a resume, preferences or a score
 * exists. Pro is untouched (they see everything). A guest's page has no open row at all. `mask` re-masks one row in
 * the caller's own shape, because only the caller knows which fields its cards read.
 *
 * This exists because the same rule was being decided in several builders and each one got it wrong differently in a
 * single day: the deadline fallback opened none, and a page served after a resume opened all of them. One count, one
 * place, applied last, so a builder cannot be wrong about it in either direction.
 */
export function enforceOpenRowCount<T extends { comp_masked?: boolean | null }>(
  jobs: T[],
  options: { paid: boolean; signedIn: boolean; page: number; mask: (job: T) => T }
): T[] {
  if (options.paid) return jobs;
  const limit = options.signedIn && options.page === 1 ? OPEN_ROWS_PER_CATEGORY : 0;
  let open = 0;
  return jobs.map((job) => {
    if (job.comp_masked !== false) return job;
    if (open < limit) { open += 1; return job; }
    return options.mask(job);
  });
}
