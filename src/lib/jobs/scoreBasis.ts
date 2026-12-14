/**
 * What a row's score actually is, in three words, for the card and for counting.
 *
 * Owner, 13 Dec: "Score dikhaoo sabka dikhao ... only 3 dikhao overall". Owner, 14 Dec, on his own Pro feed where 31 of
 * 46 cards read "Not scored yet": "every card carries a score, including Broader match and other-category cards. No
 * card may render without a number." Those rows had been scored and came out at exactly 0, so the placeholder was
 * reporting "we never rated this" about a row we had rated.
 *
 * The rule, in one place: a computed 0 is an answer and prints 0%. The placeholder belongs only to a row nobody
 * scored. The wire names which case a row is: "computed-zero" is a real calculation whose parts all came out empty,
 * "not-computed" is a row the scorer never saw (the answers read failed, or the emergency deadline read answers
 * without them). The card reads this word rather than inferring it from the number, so "we rated this 0" and "we
 * never rated it" can never collapse into the same rendering again. If most of a page's zeros are "not-computed", the
 * bug is upstream in the answers read and the card is only where it surfaced.
 */
export type ScoreBasis = "computed" | "computed-zero" | "not-computed";

export function scoreBasisOf(score: number | null | undefined): ScoreBasis {
  if (typeof score !== "number" || Number.isNaN(score)) return "not-computed";
  return score === 0 ? "computed-zero" : "computed";
}

/**
 * Whether the score a card holds is a number the scorer actually produced.
 *
 * A missing score is not a score. A zero is: the scorer rated the row and its parts came out empty, which is a real
 * answer and prints as 0%. `basis` is the wire's own word for the difference; when a payload predates the field, a
 * numeric score is treated as computed, because every numeric score the card has ever received came from the scorer.
 * One rule, one function: the card must not re-derive this from the number alone.
 */
export function scoreIsComputed(score: number | null | undefined, basis: ScoreBasis | null | undefined): score is number {
  if (typeof score !== "number" || Number.isNaN(score)) return false;
  return (basis ?? "computed") !== "not-computed";
}
