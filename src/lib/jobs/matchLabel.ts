// One tier table for one score.
//
// Owner report 9 Dec: the same 95% read "STRONG MATCH" on the card and "GREAT MATCH" in the job
// detail, because each surface carried its own thresholds (card 80/60, detail and AI panel 70/50).
// A single number must never carry two labels, so the thresholds live here and every surface maps
// the tier to its own typography.
//
// The card's table is the one kept: it is the badge a user sees first and the stricter of the two.

export type MatchTier = "strong" | "good" | "fair";

/** The single threshold table. 80 and above is strong, 60 and above is good, anything else is fair.
 *
 * Unchanged on 13 Dec: a move to 65 was written, measured and reverted. It read downward - a 62%
 * card said "Fair" where it used to say "Good" - and the owner's direction is that a reader should
 * feel they have options. The boundaries get cut once the raw-to-display calibration is settled, and
 * against the final distribution rather than today's. */
export function matchTier(score: number | null | undefined): MatchTier | null {
  if (score === null || score === undefined || !Number.isFinite(score)) return null;
  if (score >= 80) return "strong";
  if (score >= 60) return "good";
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

/**
 * The tier a row may claim, gated by the part of the score the reader actually asked about.
 *
 * Owner, 13 Dec: a BrowserStack "Engineering Manager" card in a Design & UX list read "73% GOOD MATCH" while its
 * own breakdown said Role 0%, Location 83%, Level 0%, Job type 100%, Recency 50% - the label was composed entirely
 * of location, job type and recency, and the one dimension the reader filtered on was zero. A label is a statement
 * about the job, not a weighting preference, so a row whose role part is zero claims no tier at all. The words
 * that replace it are the owner's to choose; this file renders none rather than inventing one.
 */
export function matchTierForRow(score: number | null | undefined, rolePercent?: number | null): MatchTier | null {
  if (typeof rolePercent === "number" && Number.isFinite(rolePercent) && rolePercent <= 0) return null;
  return matchTier(score);
}

/**
 * The card's label for a row whose role part is zero. Owner, 13 Dec, confirmed twice: "Different role". It is
 * authorised copy, not a placeholder, and it replaces the tier label rather than sitting beside it.
 */
export const ROLE_ZERO_CARD_LABEL = "Different role";

/** The detail's sentence form of the same fact. */
export const ROLE_ZERO_SENTENCE_LABEL = "This job is a different role from the ones you match";
