// One tier table for one score.
//
// Owner report 9 Dec: the same 95% read "STRONG MATCH" on the card and "GREAT MATCH" in the job
// detail, because each surface carried its own thresholds (card 80/60, detail and AI panel 70/50).
// A single number must never carry two labels, so the thresholds live here and every surface maps
// the tier to its own typography.
//
// 14 Dec: the cutoffs move back to 80 / 60. The 85 / 70 pair written earlier the same day was cut against a raw 0-99
// display; with the 9 Dec display curve restored the number a user sees is back in the 50-99 band, so the bands go back
// to the pair that was calibrated on it. A 95 still reads STRONG MATCH under either table. This is the ONLY place the
// two numbers exist; src/lib/jobs/__tests__/matchLabelSingleSource.test.ts fails if any other file in src prints a band
// word or decides a tier on its own.

export type MatchTier = "strong" | "good" | "fair";

/** The single threshold table. 80 and above is strong, 60 and above is good, anything else is fair. */
export function matchTier(score: number | null | undefined): MatchTier | null {
  if (score === null || score === undefined || !Number.isFinite(score)) return null;
  // Re-derived for MATCH_SCORE_VERSION 13 (owner, 15 Dec, via main): same percentile method as gradeForScore, so a card
  // that said STRONG MATCH yesterday still says it today. 80 -> 74 and 60 -> 64 keep the card mix identical on the
  // corpus that measures it: strong 3 / good 5 / fair 44 before and after.
  if (score >= 74) return "strong";
  if (score >= 64) return "good";
  return "fair";
}

/** Card badge wording (rendered uppercase by its own class). */
export const MATCH_TIER_CARD_LABEL = {
  strong: "STRONG MATCH",
  good: "GOOD MATCH",
  fair: "FAIR MATCH",
} as const satisfies Record<MatchTier, string>;

/**
 * A computed zero is its own answer, not a band: nothing in this row matched. Printing it under "Fair match" is the
 * contradiction the owner called out on 13 Dec, and leaving the panel blank instead makes the card and the panel
 * disagree about the same number (card 0%, panel "not available"). One word, from the same file as the bands.
 */
export const NO_MATCH_LABEL = "No match";

/** Detail and AI panel wording. */
export const MATCH_TIER_SENTENCE_LABEL = {
  strong: "Strong match",
  good: "Good match",
  fair: "Fair match",
} as const satisfies Record<MatchTier, string>;
