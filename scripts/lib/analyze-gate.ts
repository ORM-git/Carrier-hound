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

/* ---------------------------------------------------------------------------------------------
 * What to call.
 *
 * The ANALYZE work is split per table so each call has its own statement budget. Applying that
 * SQL is the owner's step, so this module calls the split first and falls back to the single
 * analyze_after_ingest() call while an environment does not have it. The fallback can be removed
 * once both functions exist in every environment; until then a missing function is a skip, not a
 * failure, exactly as it was before the split.
 *
 * 1 Jan 2027: production has neither split function, so every run takes the fallback. The function there analyzes
 * job_descriptions and companies and not jobs, although the fallback below lists jobs as refreshed.
 * ------------------------------------------------------------------------------------------- */

export const SPLIT_ANALYZE_FUNCTIONS = ['analyze_jobs_stats', 'analyze_secondary_stats'] as const;
export const LEGACY_ANALYZE_FUNCTION = 'analyze_after_ingest';

export type RpcResult = { error: { message: string } | null };
/** split: both new functions. mixed: jobs split, secondary fell back. legacy: neither exists. error: a real failure. */
export type AnalyzePath = 'split' | 'mixed' | 'legacy' | 'error';
export type AnalyzeOutcome = {
  path: AnalyzePath;
  calls: string[];
  refreshed: string[];
  errors: string[];
};

/** PostgREST answers a call to a function that does not exist with PGRST202 and this wording. */
export function isMissingAnalyzeFunction(message: string): boolean {
  return /could not find|does not exist|PGRST202|function/i.test(message);
}

export async function refreshPlannerStats(
  rpc: (fn: string) => PromiseLike<RpcResult>,
  log: (line: string) => void = () => {},
  warn: (line: string) => void = () => {},
): Promise<AnalyzeOutcome> {
  const calls: string[] = [];
  const run = async (fn: string) => {
    calls.push(fn);
    return await rpc(fn);
  };

  const legacy = async (path: AnalyzePath): Promise<AnalyzeOutcome> => {
    const { error } = await run(LEGACY_ANALYZE_FUNCTION);
    if (!error) return { path, calls, refreshed: ['jobs', 'job_descriptions', 'companies'], errors: [] };
    if (isMissingAnalyzeFunction(error.message)) {
      log('- Skipping post-ingest ANALYZE: analyze_after_ingest is not applied yet (migration 20261106q_analyze_after_ingest.sql).');
    } else {
      warn(`- Post-ingest ANALYZE RPC error (non-fatal): ${error.message}`);
    }
    return { path: 'error', calls, refreshed: [], errors: [error.message] };
  };

  // Jobs first: it is the table behind the statement timeouts, and it is the one worth spending the
  // budget on if only one call can finish.
  const jobs = await run(SPLIT_ANALYZE_FUNCTIONS[0]);
  if (jobs.error) {
    if (isMissingAnalyzeFunction(jobs.error.message)) return await legacy('legacy');
    // A timeout is not a missing function: report it, and do not spend a second call on the tables
    // the same budget just failed to cover.
    warn(`- Post-ingest ANALYZE RPC error (non-fatal): ${jobs.error.message}`);
    return { path: 'error', calls, refreshed: [], errors: [jobs.error.message] };
  }

  const secondary = await run(SPLIT_ANALYZE_FUNCTIONS[1]);
  if (secondary.error) {
    if (isMissingAnalyzeFunction(secondary.error.message)) return await legacy('mixed');
    warn(`- Post-ingest ANALYZE RPC error (non-fatal): ${secondary.error.message}`);
    return { path: 'error', calls, refreshed: ['jobs'], errors: [secondary.error.message] };
  }

  return { path: 'split', calls, refreshed: ['jobs', 'job_descriptions', 'companies'], errors: [] };
}
