/**
 * Whether a match-score breakdown has anything to explain.
 *
 * A measured zero can appear as zero, but bars with no evidence do not explain it.
 * Keep the numeric score rule separate from deciding whether to show the breakdown.
 */
export function barsHaveEvidence(values: Array<number | null | undefined>): boolean {
  return values.some((v) => typeof v === "number" && Number.isFinite(v) && v > 0);
}
