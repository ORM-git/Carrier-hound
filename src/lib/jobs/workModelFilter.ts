/**
 * The Work model chip, as a filter rather than a relaxation.
 *
 * Owner, 13 Dec: "filters that work". Until this existed the parameter only pushed the `work_model` rung onto the
 * relaxation ladder, so choosing Onsite changed the answer by letting through rows that were not onsite - the same
 * lie as the category padding, on a different chip.
 *
 * The chip's values are the keys of WORK_MODEL_FILTER_LABELS: `remote`, `hybrid`, `onsite`, comma-separated when
 * more than one is picked. `remote` alone cannot express them: `remote = false` is both onsite (561,505 active rows)
 * and hybrid (38,597), so the column that distinguishes them is `remote_scope`.
 */
const CLAUSE: Record<string, string> = {
  remote: "remote.eq.true",
  hybrid: "remote_scope.eq.hybrid",
  onsite: "remote_scope.eq.onsite",
};

/** PostgREST OR clauses for the picked work models. Empty means the chip is not filtering. */
export function workModelClauses(raw: string | null | undefined): string[] {
  return (raw || "")
    .split(",")
    .map((w) => w.trim().toLowerCase())
    .filter((w) => w && w !== "all")
    .map((w) => CLAUSE[w])
    .filter((c): c is string => Boolean(c));
}
