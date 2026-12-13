import type { TrackedApplication } from "./types";

/** The only field this helper may change. */
export type AppliedAtPatch = Pick<TrackedApplication, "appliedAt">;

/**
 * Compute the change needed to record when an existing tracker row was applied,
 * without touching its stage or any other field.
 *
 * - Missing `appliedAt`: returns `{ appliedAt: confirmedAt }`.
 * - Existing `appliedAt`: returns `null` (no change).
 *
 * Pure: the input row is never mutated.
 */
export function computeAppliedAtPatch(
  row: Pick<TrackedApplication, "appliedAt">,
  confirmedAt: string,
): AppliedAtPatch | null {
  if (row.appliedAt) return null;
  return { appliedAt: confirmedAt };
}
