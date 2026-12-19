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
