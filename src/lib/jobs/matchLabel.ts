// One tier table for one score.
//
// Owner report 9 Dec: the same 95% read "STRONG MATCH" on the card and "GREAT MATCH" in the job
// detail, because each surface carried its own thresholds (card 80/60, detail and AI panel 70/50).
// A single number must never carry two labels, so the thresholds live here and every surface maps
// the tier to its own typography.
//
// 14 Dec: the cutoffs move to 85 / 70 (owner's Jobright-parity call). Their observed cards put STRONG
// at or above 88 and GOOD above 69 (a 69 is FAIR), so 85 and 70 are the fit. This is the ONLY place
// the two numbers exist; src/lib/jobs/__tests__/matchLabelSingleSource.test.ts fails if any other
// file in src prints a band word or decides a tier on its own.

export type MatchTier = "strong" | "good" | "fair";

/** The single threshold table. 85 and above is strong, 70 and above is good, anything else is fair. */
export function matchTier(score: number | null | undefined): MatchTier | null {
  if (score === null || score === undefined || !Number.isFinite(score)) return null;
  if (score >= 85) return "strong";
  if (score >= 70) return "good";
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
