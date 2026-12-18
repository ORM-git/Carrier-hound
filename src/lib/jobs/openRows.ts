/**
 * How many rows of a category a reader who has not paid gets open, and the one predicate that decides it.
 *
 * Owner, 18 Dec 2026 (app chat), asked what an account that has not paid sees on the feed: "Jo catagory pick karega
 * uska 5 jobs okk" - the five belong to the category the reader picked, not five from every category on one page - and
 * on the demo that becomes "dummy score ke sath jobs dikha dena niche ka score b masked kardena", so the rows below the
 * five are masked along with their scores.
 *
 * One predicate on purpose. A card that is open but whose score is masked, or a score that shows on a row the server
 * withheld, are both a half-state: the first claims an open listing and hides why it matters, the second leaks the
 * ranking signal the paywall exists to hold. Card openness and score visibility are therefore the same question, asked
 * once, here.
 *
 * A paid reader is unaffected: every row is open and every score shows, which is what they see today.
 */
export const OPEN_ROWS_PER_CATEGORY = 5;

/** The rank past which a reader who has not paid gets nothing open. A paid reader has no limit. */
export function openRowRankLimit(paid: boolean): number {
  return paid ? Number.POSITIVE_INFINITY : OPEN_ROWS_PER_CATEGORY;
}

/**
 * Is this row open for this reader? `rank` is the row's position among the rows the rule counts - the reader's own
 * order, inside the category they picked - so the answer is positional and cannot be asked for by a client.
 */
export function rowIsOpen(paid: boolean, rank: number): boolean {
  if (paid) return true;
  if (!Number.isFinite(rank) || !Number.isInteger(rank) || rank < 0) return false;
  return rank < OPEN_ROWS_PER_CATEGORY;
}

/** The score shows exactly when the row is open: same predicate, so the two can never drift apart. */
export function scoreShowsForRow(paid: boolean, rank: number): boolean {
  return rowIsOpen(paid, rank);
}
