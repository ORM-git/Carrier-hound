import type { Relaxation } from "@/lib/checklist/tierContinuation";
import { DEGRADED_RELAXATION } from "@/lib/jobs/relaxationLadder";

export type RowProvenance = { tier: number; relaxations: Relaxation[] };

/**
 * Mark every row a pool fallback served, and never overwrite a row that already says why it is here.
 *
 * Owner, 14 Dec: a pool fallback that widens the list gets no banner - the rows themselves say it, with the pill the
 * card already renders. A row that came from a ladder rung already carries a more specific reason ("your job type was
 * relaxed", not "search was slow"), so it keeps its own rungs and the card keeps showing that reason. The fallback
 * marking only fills the rows that would otherwise widen in silently.
 *
 * The same rule is why a deadline fallback is not marked here: it never ranked anything, so a row from it can carry
 * neither a true number nor a true pill, and the page answers that one with its own notice.
 */
export function markDegradedRows(
  rows: readonly { id: string | number }[],
  provenance: Map<string, RowProvenance> | null | undefined,
  degradedReason: string | null | undefined,
): Map<string, RowProvenance> | null {
  if (!degradedReason) return provenance ?? null;
  const marked = provenance ?? new Map<string, RowProvenance>();
  for (const row of rows) {
    const id = String(row.id);
    if (!marked.has(id)) marked.set(id, { tier: 1, relaxations: [DEGRADED_RELAXATION as unknown as Relaxation] });
  }
  return marked;
}
