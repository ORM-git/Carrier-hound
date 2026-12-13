/**
 * What a row's score actually is, in three words, for the card and for counting.
 *
 * Owner, 13 Dec: the card never prints 0, because a computed 0 and a placeholder 0 are the same thing to a reader and a
 * row the scoring had nothing to say about is not worth a percentage. That leaves the two cases looking identical on
 * screen, so the wire names them: "computed-zero" is a real calculation whose parts all came out zero, "not-computed"
 * is a row nobody scored (the answers read failed, or the emergency deadline read answers without them). If most of a
 * page's zeros are "not-computed", the bug is upstream in the answers read and the card is only where it surfaced.
 */
export type ScoreBasis = "computed" | "computed-zero" | "not-computed";

export function scoreBasisOf(score: number | null | undefined): ScoreBasis {
  if (typeof score !== "number" || Number.isNaN(score)) return "not-computed";
  return score === 0 ? "computed-zero" : "computed";
}
