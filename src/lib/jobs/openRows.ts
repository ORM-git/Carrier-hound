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
