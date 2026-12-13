/**
 * The match score as the owner defined it on 13 Dec: skills + relevant experience + seniority + industry + years of
 * experience, on a 0-100 scale, with location, job type and recency out of the match entirely (they are filters, not
 * fit), and +15 on top when the subtotal is below 80.
 *
 * Three rules shape this file, and they matter more than the weights:
 *
 * 1. A part with no data is ABSENT, never zero. A zero reads as "you do not match" when the truth is "we do not
 *    know". Absent parts contribute nothing and are named in `absent` so a surface can say so.
 * 2. No part may reach the top band on its own, so the score is NOT rescaled over the parts that happen to be
 *    present: a row whose only present part is seniority scores 20, not 100.
 * 3. The boost fires only on a basis wide enough to mean something, and a thin number is marked as thin. There is no
 *    cap on top of that, because none is needed: coverage below 50% means the present parts total less than 50
 *    points, so the subtotal cannot exceed 49 and the top band (80) is arithmetically out of reach. A cap there
 *    would be a mechanism that never binds, which is worse than no mechanism - it reads as protection while doing
 *    nothing.
 *
 * Today three of the five parts have no data on at least one side (skills on 30 of the newest 1,000 rows, industry
 * nowhere, years nothing on the reader's side), so the wiring supplies null for them and this file keeps the shape
 * that switches them on without another rewrite.
 */

/** Weights in points out of 100. Owner-approved 13 Dec: skills 35, relevant experience 20, seniority 20, industry 15, years 10. */
export const COMPOSITION_WEIGHTS = {
  skills: 35,
  experience: 20,
  seniority: 20,
  industry: 15,
  years: 10,
} as const;

export type CompositionPart = keyof typeof COMPOSITION_WEIGHTS;

/** The five parts, in the owner's order, so every surface lists them the same way. */
export const COMPOSITION_PARTS: readonly CompositionPart[] = ["skills", "experience", "seniority", "industry", "years"];

/** One part's earned fraction (0..1) of its own maximum, or null when the data needed to compute it is absent. */
export type CompositionInput = Record<CompositionPart, number | null>;

export interface CompositionResult {
  /** The printed score, 0-100. Null means nothing could be computed: no number at all, never 0 and never 50. */
  score: number | null;
  /** The earned points before any boost, out of the full 100. Not rescaled over the present parts. */
  subtotal: number;
  /** The share of the 100 points that the present parts could cover, 0..1. */
  coverage: number;
  /** Whether the +15 fired. */
  boostApplied: boolean;
  /** Below the number-prints threshold: the number is shown with a "limited information" mark. */
  limitedInformation: boolean;
  present: CompositionPart[];
  absent: CompositionPart[];
}

/** Below this coverage the +15 does not fire: a boost on a thin basis is how one dimension reads as a strong match. */
export const BOOST_MIN_COVERAGE = 0.5;
/** Below this coverage the number still prints, but carries the limited-information mark. */
export const LIMITED_INFORMATION_BELOW = 0.4;
/** The strong-match threshold every surface already uses (src/lib/jobs/matchLabel.ts). */
export const TOP_BAND_SCORE = 80;
/** The owner's rule: +15 when the subtotal is under 80. */
export const BELOW_EIGHTY_BOOST = 15;

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

export function composeMatchScore(input: CompositionInput): CompositionResult {
  const present: CompositionPart[] = [];
  const absent: CompositionPart[] = [];
  let subtotal = 0;
  let presentMax = 0;

  for (const part of COMPOSITION_PARTS) {
    const raw = input[part];
    if (typeof raw !== "number" || !Number.isFinite(raw)) {
      absent.push(part);
      continue;
    }
    present.push(part);
    const max = COMPOSITION_WEIGHTS[part];
    presentMax += max;
    subtotal += clamp01(raw) * max;
  }

  const coverage = presentMax / 100;
  if (present.length === 0) {
    return {
      score: null, subtotal: 0, coverage: 0, boostApplied: false,
      limitedInformation: true, present, absent,
    };
  }

  const roundedSubtotal = Math.round(subtotal * 100) / 100;
  const boostApplied = coverage >= BOOST_MIN_COVERAGE && roundedSubtotal < TOP_BAND_SCORE;
  const score = Math.min(100, roundedSubtotal + (boostApplied ? BELOW_EIGHTY_BOOST : 0));
  // No cap: below 50% coverage the present parts total under 50 points, so `score` is under 80 by construction.

  return {
    score: Math.round(score),
    subtotal: roundedSubtotal,
    coverage: Math.round(coverage * 100) / 100,
    boostApplied,
    // Thin basis only. A reader whose every part is present and who simply fits badly is NOT a thin measurement:
    // "we do not know enough" and "we know, and it is not a fit" must never look alike.
    limitedInformation: coverage < LIMITED_INFORMATION_BELOW,
    present,
    absent,
  };
}
