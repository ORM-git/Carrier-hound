// One tier table for one score.
//
// Owner report 9 Dec: the same 95% read "STRONG MATCH" on the card and "GREAT MATCH" in the job
// detail, because each surface carried its own thresholds (card 80/60, detail and AI panel 70/50).
// A single number must never carry two labels, so the thresholds live here and every surface maps
// the tier to its own typography.
//
// The card's table is the one kept: it is the badge a user sees first and the stricter of the two.

export type MatchTier = "strong" | "good" | "fair";

/** The single threshold table. 80 and above is strong, 65 and above is good, anything else is fair.
 *
 * Owner direction 13 Dec: calibrate the labels to the measured score distribution (India sample:
 * median 51.5, p75 64.7, 22% at or above 70). At 60 the top third of the feed read "GOOD MATCH";
 * at 65 the badge sits on the quarter of rows that are actually above the bulk. */
export function matchTier(score: number | null | undefined): MatchTier | null {
  if (score === null || score === undefined || !Number.isFinite(score)) return null;
  if (score >= 80) return "strong";
  if (score >= 65) return "good";
  return "fair";
}

/** Card badge wording (rendered uppercase by its own class). */
export const MATCH_TIER_CARD_LABEL = {
  strong: "STRONG MATCH",
  good: "GOOD MATCH",
  fair: "FAIR MATCH",
} as const satisfies Record<MatchTier, string>;

/** Detail and AI panel wording. */
export const MATCH_TIER_SENTENCE_LABEL = {
  strong: "Strong match",
  good: "Good match",
  fair: "Fair match",
} as const satisfies Record<MatchTier, string>;
