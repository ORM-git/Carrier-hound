/**
 * Which indexes this week's maintenance rebuilds.
 *
 * The old path asked public.reindex_bloated_indexes to rebuild every index above the size threshold inside ONE
 * statement, and that statement was cancelled by the role's statement timeout every week (three cron_run_logs rows:
 * 12 Dec dry run, 14 Dec and 20 Dec cancelled at ~15s). REINDEX CONCURRENTLY cannot run inside a function, so the loop
 * left the database and this is the part that decides what it does.
 *
 * One index per run is the shape that fits a 15-second role ceiling and keeps the feed readable while it runs. Which
 * one is a policy, not a detail: picking the largest every week rebuilds one index forever and never touches the other
 * twenty-two, so the plan is least-recently-rebuilt first, never-rebuilt ahead of everything, larger index breaking a
 * tie, and never two indexes on the same table in one run.
 */

/** The columns public.reindex_bloated_indexes returns that the plan needs. */
export type ReindexCandidate = {
  schema_name: string;
  table_name: string;
  index_name: string;
  size_bytes: number;
};

/** A row of public.index_maintenance_log. */
export type ReindexHistoryRow = {
  index_name: string;
  last_reindexed_at: string;
};

export type PlanOptions = {
  /** How many indexes this run may rebuild. The workflow passes 1. */
  limit: number;
};

/**
 * Orders the candidates and takes up to `limit`, at most one per table.
 *
 * Ties are broken by index name so two runs with the same inputs plan the same index: a plan that shuffles would make a
 * failed run impossible to tell from a different one.
 */
export function planReindex(
  candidates: readonly ReindexCandidate[],
  history: readonly ReindexHistoryRow[],
  options: PlanOptions
): ReindexCandidate[] {
  const limit = Math.max(0, Math.floor(options.limit));
  if (limit === 0) return [];

  // The newest row per index, not the last row read: the table is append-only and the caller's order is not part of
  // the contract, so a descending read would otherwise make the OLDEST rebuild look like the most recent one.
  const lastByIndex = new Map<string, number>();
  for (const row of history) {
    const at = Date.parse(row.last_reindexed_at);
    if (!Number.isFinite(at)) continue;
    const seen = lastByIndex.get(row.index_name);
    lastByIndex.set(row.index_name, seen === undefined ? at : Math.max(seen, at));
  }

  const ranked = [...candidates].sort((a, b) => {
    const lastA = lastByIndex.get(a.index_name) ?? Number.NEGATIVE_INFINITY;
    const lastB = lastByIndex.get(b.index_name) ?? Number.NEGATIVE_INFINITY;
    if (lastA !== lastB) return lastA - lastB;
    if (a.size_bytes !== b.size_bytes) return b.size_bytes - a.size_bytes;
    return a.index_name < b.index_name ? -1 : a.index_name > b.index_name ? 1 : 0;
  });

  const planned: ReindexCandidate[] = [];
  const tables = new Set<string>();
  for (const candidate of ranked) {
    if (planned.length >= limit) break;
    const table = `${candidate.schema_name}.${candidate.table_name}`;
    if (tables.has(table)) continue;
    tables.add(table);
    planned.push(candidate);
  }
  return planned;
}

/**
 * The statement for one index, quoted.
 *
 * CONCURRENTLY is the whole point: a plain REINDEX takes ACCESS EXCLUSIVE on the table for the whole rebuild, so a
 * reader cannot even read the feed while it runs. This form does not block reads or writes. It also cannot run inside a
 * transaction block, which is why this is one statement issued on its own connection and never batched with another.
 */
export function reindexStatement(candidate: ReindexCandidate): string {
  const quote = (identifier: string) => `"${identifier.replace(/"/g, '""')}"`;
  return `REINDEX INDEX CONCURRENTLY ${quote(candidate.schema_name)}.${quote(candidate.index_name)}`;
}
