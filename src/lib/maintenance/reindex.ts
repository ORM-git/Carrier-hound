/** A row returned by public.reindex_bloated_indexes: a candidate, not an action. */
export type ReindexCandidate = {
  schema_name: string;
  table_name: string;
  index_name: string;
  size_bytes: number;
  size_pretty: string;
};

/**
 * What the weekly report says. Nothing was rebuilt: the function selects candidates and this counts them, because a
 * concurrent rebuild cannot run through PostgREST (every request there is a transaction) or through the maintainer's
 * SQL access, which is the same transaction-wrapped endpoint. The rebuild is a documented manual step - see the
 * migration header for the command and for the invalid-index check that follows it.
 */
export function summarizeReindexCandidates(rows: readonly ReindexCandidate[]) {
  const largest = rows.reduce<ReindexCandidate | null>(
    (best, row) => (best === null || row.size_bytes > best.size_bytes ? row : best),
    null
  );
  return {
    candidates: rows.length,
    largest: largest ? `${largest.schema_name}.${largest.index_name} (${largest.size_pretty})` : null,
    status: "success" as const,
    errorMessage: null,
  };
}
