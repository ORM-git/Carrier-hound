// The display floor as a part of its own (owner, 25 Dec 2026: "floor as a part, decided").
//
// A floored row prints the display minimum (35) while its four measured shares add up to less (32, 25). A total whose
// parts do not sum is a number the reader cannot check, so the difference is shown as its own part, next to Skills,
// Experience, Seniority and Industry, and the visible parts add up to the printed total exactly. This is display only:
// the floor, the score and the shares are what the server sent; nothing here rescores.
//
// No part when there is nothing to show: an unfloored row, a row with no shares, or a difference of 0 or less gets
// null, so no "+0" line is ever drawn.

export const FLOOR_PART_LABEL = "Floor";

type FloorInput = {
  floorApplied?: boolean;
  shares?: { skills: number; experience: number; seniority: number; industry: number } | null;
} | null | undefined;

/** The points the display floor added to the measured shares, or null when it added none. */
export function floorPartValue(score: number | null | undefined, breakdown: FloorInput): number | null {
  if (breakdown?.floorApplied !== true) return null;
  if (typeof score !== "number" || !Number.isFinite(score)) return null;
  const s = breakdown.shares;
  if (!s) return null;
  const measured = s.skills + s.experience + s.seniority + s.industry;
  const added = score - measured;
  return added > 0 ? added : null;
}
