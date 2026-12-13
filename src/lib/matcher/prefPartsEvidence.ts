/**
 * Whether a match-score breakdown has anything to explain.
 *
 * Owner rule, 9 Dec: every job shows at least 50 (remapMatchScore floors a raw 0 to 50). That stays. But a fit that
 * found nothing returns five zeros, and printing them under the floored total tells the reader the number is
 * invented, which is the one thing the panel exists to prevent (report, 10 Dec: 50% FAIR MATCH above Role 0,
 * Location 0, Level 0, Job type 0, Recency 0).
 *
 * So the total keeps the floor and the bars simply do not render when every part is zero. A row with a real fit or a
 * server score renders exactly as before.
 */
export function barsHaveEvidence(values: Array<number | null | undefined>): boolean {
  return values.some((v) => typeof v === "number" && Number.isFinite(v) && v > 0);
}
