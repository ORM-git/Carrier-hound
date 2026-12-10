/**
 * Bug 11 (owner call, 10 Dec): "a fabricated score is worse than no score ... never ship a placeholder number."
 *
 * A Free-tier score is computed from the fields the free tier may see, and on the live feed that produced
 * the same one or two numbers for every card (67% and 59% across a 75-card page). A number that cannot tell
 * one job from another is not a score. This decides, for one page of cards, whether the free score carries
 * any information at all: it does not when ten or more cards show two distinct values or fewer.
 *
 * Only ever used to hide the free number. Pro scores and the paid scoring path are untouched, and nothing here
 * changes which rows a user sees or how they are ordered.
 */
export const MIN_CARDS_FOR_SPREAD = 10;
export const MAX_DISTINCT_SCORES = 2;

export function freeScoreCarriesNoInformation(scores: Array<number | null | undefined>): boolean {
  const values = scores.filter((s): s is number => typeof s === "number" && Number.isFinite(s));
  if (values.length < MIN_CARDS_FOR_SPREAD) return false;
  return new Set(values).size <= MAX_DISTINCT_SCORES;
}
