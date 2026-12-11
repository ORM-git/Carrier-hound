/**
 * The post-ingest ANALYZE gate (Database row #73, migration 20261106q).
 *
 * Planner statistics go stale from every row that changes, not only from rows that
 * are new. Postgres decides its own autovacuum ANALYZE threshold on
 * n_mod_since_analyze, which counts inserts, updates and deletes together, so a shard
 * that mostly updates a table moves it exactly as a shard that mostly inserts.
 *
 * Gating on inserts alone therefore skipped the refresh for the shard shape that
 * needs it most: run 48637859403 wrote 100 inserts and 4,446 updates and refreshed
 * no statistics at all.
 */

/** Rows that moved planner statistics in this run: inserts plus updates. */
export function analyzeWork(inserted: number, updated: number): number {
  const ins = Number.isFinite(inserted) ? Math.max(0, inserted) : 0;
  const upd = Number.isFinite(updated) ? Math.max(0, updated) : 0;
  return ins + upd;
}

/**
 * True when the run wrote enough rows to be worth a stats refresh.
 * A threshold of 0 (INGEST_ANALYZE_MIN_INSERTS=0) restores always-analyze.
 */
export function shouldAnalyzeAfterIngest(inserted: number, updated: number, threshold: number): boolean {
  if (!Number.isFinite(threshold) || threshold <= 0) return true;
  return analyzeWork(inserted, updated) >= threshold;
}
