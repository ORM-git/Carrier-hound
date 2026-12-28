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
 *
 * `widened` is the one read that dropped filters of its own (28 Dec 2026). Its rows name them beside the slow-search
 * reason, and a row of that read that was marked as a strict match is marked again: it is not one. `dropped` is null
 * when the names could not be found: such a row says only that the search was slow, and it is not strict either.
 */
export function markDegradedRows(
  rows: readonly { id: string | number }[],
  provenance: Map<string, RowProvenance> | null | undefined,
  degradedReason: string | null | undefined,
  widened?: { ids: ReadonlySet<string>; dropped: readonly Relaxation[] | null },
): Map<string, RowProvenance> | null {
  if (!degradedReason) return provenance ?? null;
  const marked = provenance ?? new Map<string, RowProvenance>();
  for (const row of rows) {
    const id = String(row.id);
    const dropped = widened?.ids.has(id) ? widened.dropped : [];
    const isWidened = !dropped || dropped.length > 0;
    if (!marked.has(id) || (isWidened && marked.get(id)!.relaxations.length === 0)) {
      marked.set(id, { tier: 1, relaxations: [DEGRADED_RELAXATION as unknown as Relaxation, ...(dropped ?? [])] });
    }
  }
  return marked;
}

const NOT_A_CONDITION = new Set(["from", "select", "order", "range", "limit"]);

/** The conditions a builder puts on its query, as text. The builder gets a recorder in place of the database, so nothing is sent. */
export function clausesOf(build: (db: any) => unknown): string[] {
  const clauses: string[] = [];
  const recorder: any = new Proxy({}, {
    get: (_target, method) => method === "then" ? undefined : (...args: unknown[]) => {
      if (!NOT_A_CONDITION.has(String(method))) clauses.push(`${String(method)}(${JSON.stringify(args)})`);
      return recorder;
    },
  });
  build(recorder);
  return clauses;
}

/**
 * The name of each condition that the strict query has and the read's query does not.
 *
 * `carried` is what the read applies in a form of its own (a list of equalities for an or-list). `names` says which
 * filter a condition belongs to. A condition in neither goes by its column, so a filter that nobody listed is named.
 */
export function droppedFilters(strict: readonly string[], read: readonly string[], carried: readonly string[], names: Record<string, readonly string[]>): string[] {
  const dropped = strict
    // The page's own position in the list is not a filter.
    .filter((clause) => !read.includes(clause) && !clause.includes("id.lt."))
    .map((clause) => Object.keys(names).find((name) => names[name].includes(clause)) ?? /[("]([a-z_]+)["., ]/.exec(clause)?.[1] ?? "unknown");
  return [...new Set(dropped)].filter((name) => !carried.includes(name));
}
