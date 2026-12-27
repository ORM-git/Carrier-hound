/**
 * "Has an ingest finished since X?" - one definition, for every refresh that is driven by the corpus moving.
 *
 * Two refreshers now ask it: the radar aggregate (whose `dataAsOf` is this finish) and the job-function facet snapshot
 * (whose counts only change when an ingest writes jobs). A second spelling of the status list would let the two
 * disagree about what "an ingest finished" means, which is the defect class this repo has already paid for once with
 * two select constants and one fix.
 *
 * The definition itself is not invented here - it is the one the payload builder and the source-health check already
 * use (scripts/check-source-health.ts: success or warning), and it is written down with its reasons below.
 */
export const COMPLETED_INGEST_STATUSES = ['success', 'warning'] as const;

export interface NewestCompletedIngest {
  finished_at: string | null;
  total_active?: number | null;
  total_verified?: number | null;
}

/**
 * The newest COMPLETED ingest row, or null when there is none.
 *
 * Rows are written when a shard finishes (scripts/ingest.ts:1617), so started_at and finished_at diverge whenever a
 * long run starts before a short one and ends after it; ordering by started_at records the older instant and the site
 * claims to be fresher than its data. nullsFirst: false is load-bearing, not style: Postgres sorts NULLs first on
 * DESC, so without it a row still in flight (finished_at null) becomes the "newest completed" ingest.
 *
 * The status filter is the other half of "completed", and it is the half that failed on 14 Dec.
 * close_stale_ingest_runs (scripts/scraper/run_ingestion.py) marks a row a killed process left open as "interrupted"
 * and writes finished_at = now, so a reaper stamp - hours after the last real finish - became the newest finished_at
 * and the site claimed 13:38:43Z of data when the last ingest to complete had finished at 07:58:51Z. Stale data
 * advertising itself as fresh is worse than stale data.
 *
 * No try/catch on purpose: a caller that cannot read this must decide for itself whether that means "refresh anyway"
 * or "fail". Swallowing it here would silently turn a read failure into "nothing has finished", which is the one
 * answer that stops a refresh.
 */
export async function newestCompletedIngest(supabase: any): Promise<NewestCompletedIngest | null> {
  const { data } = await supabase
    .from('ingest_runs')
    .select('finished_at, total_active, total_verified')
    .in('status', COMPLETED_INGEST_STATUSES as unknown as string[])
    .order('finished_at', { ascending: false, nullsFirst: false })
    .limit(1)
    .maybeSingle();
  return data ?? null;
}
