/**
 * How many of the demo's cards are open while the tour runs.
 *
 * Owner, 18 Dec 2026 (app chat): "Jo catagory pick karega uska 5 jobs okk" - the five belong to the category the
 * reader picked, not five from every category on one page - and on the demo "dummy score ke sath jobs dikha dena
 * niche ka score b masked kardena", so the rows below the five are masked along with their scores.
 *
 * This constant is the demo's number, and only the demo's. The feed decides openness from the stored `comp_masked`
 * flag on the row, not from this file. The two surfaces are separate on purpose: a change to the demo's window must
 * not move what a signed-in reader sees on the feed, which is what happened when this constant was first wired into
 * the feed routes and both had to be restored.
 */
export const OPEN_ROWS_PER_CATEGORY = 5;
