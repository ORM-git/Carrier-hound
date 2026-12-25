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
export type ScoreBasis = "computed" | "computed-zero" | "not-computed" | "text-missing";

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
  // An allowlist, not "anything but not-computed": a new basis value must decide for itself whether it prints a number,
  // and the safe default for one that has not is "no".
  return (basis ?? "computed") === "computed" || basis === "computed-zero";
}

/**
 * The basis for a row that has just been scored, which is the score's own word unless the posting's text was missing.
 *
 * `text-missing` means exactly one thing (Main, 24 Dec): we could not read the posting's text - whether the read failed
 * or the stored text does not exist. It is not "we never rated this row" (that is `not-computed`) and it is not "the
 * reader has no resume" (that is the resume prompt). One cause per value, or the label starts lying in a new way.
 *
 * The score is still computed and still ranks the row; it is only not printed. A blind row measures HIGHER than the
 * same row with its text - measured 77 against 89 - because the part it cannot evaluate is dropped and the rest
 * re-weights upward, so printing it promises a match the site withdraws on open.
 */
export function scoreBasisFor(
  score: number | null | undefined,
  row: { description?: unknown } | null | undefined
): ScoreBasis {
  const basis = scoreBasisOf(score);
  if (basis === "not-computed") return basis;
  const text = typeof row?.description === "string" ? row.description.trim() : "";
  return text.length === 0 ? "text-missing" : basis;
}
