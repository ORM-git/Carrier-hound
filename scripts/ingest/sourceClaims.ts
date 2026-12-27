/**
 * Cross-lane board claims (24 Dec 2026).
 *
 * The TypeScript lane and the Python lane fetch overlapping boards with different normalisations, and neither knows
 * what the other is doing. Measured over the 24 hours to 24 Dec 05:30Z: six windows had a run of each lane alive at
 * once, two of them with both lanes working, and in one the Python run rewrote every row of two boards (350 rows:
 * airbnb 198, figma 152) minutes after this lane had written them - the same postings, two versions, whichever lane
 * ran last deciding what a reader sees.
 *
 * This claims the boards a run is about to fetch, skips the ones another live run holds, and releases them when the
 * run is done. The functions live in supabase/migrations/20261224d_ingest_source_claims.sql.
 *
 * It removes the concurrent case only. Two lanes still take turns rewriting each other on successive visits; stopping
 * that needs a cadence rule reading last_visited_at, which the table carries so the rule can come later without a
 * second migration.
 *
 * Off unless INGEST_SOURCE_CLAIMS is on, and fail-open when the functions are missing or error: a claim table that
 * stops the crawl would be worse than a collision, so the run proceeds as it does today and counts the degradation.
 */

export const INGEST_SOURCE_CLAIMS_FLAG = 'INGEST_SOURCE_CLAIMS';

/** Which lane this code is. A column, so a run's log can say "held by the other lane" instead of inferring it. */
export const SOURCE_CLAIM_LANE = 'ts' as const;

/**
 * A claim lives longer than a run can. The ingest job's own timeout is 140 minutes (.github/workflows/ingest.yml) and
 * the source loop stops itself at 100, so a claim that expired at 120 minutes could be taken underneath a run that was
 * still working - which is the collision this table exists to prevent. 150 minutes is the job timeout plus ten, and a
 * killed runner still blocks a board for at most one cycle: no reaper is needed, an expired claim is claimable again.
 */
export const SOURCE_CLAIM_TTL_SECONDS = 9000;

/** Ids per call. 1,500 boards is 15 calls, against 5-6 round trips per source the run already spends. */
export const SOURCE_CLAIM_CHUNK = 100;

/**
 * The flag, off unless it is set to a truthy word. Takes a plain record rather than NodeJS.ProcessEnv so a cell can
 * pass a literal without a cast; process.env satisfies it.
 */
export function sourceClaimsEnabled(env: Record<string, string | undefined> = process.env): boolean {
  const raw = (env[INGEST_SOURCE_CLAIMS_FLAG] || '').trim().toLowerCase();
  return raw === '1' || raw === 'true' || raw === 'yes';
}

export interface ClaimResult {
  /** The boards this run may fetch. On a degraded call this is every id it asked for. */
  claimed: Set<string>;
  /** True when the claim functions could not answer and the run is proceeding as it did before this existed. */
  degraded: boolean;
  /** How many boards were refused because another live run holds them. */
  heldByOtherLane: number;
}

/**
 * Claim `sourceIds` for `runId`. Insert-or-fail in the database, so the rows that come back are the boards this run
 * may fetch; anything missing is held by another live run or was refused.
 *
 * Never throws. A failed chunk marks the result degraded and lets the run have those boards: the whole point of the
 * claim is to stop a collision, not to become a new way for the crawl to stop.
 */
export async function claimSources(
  supabase: { rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { message?: string } | null }> },
  sourceIds: string[],
  runId: string,
  opts: { ttlSeconds?: number; chunk?: number; log?: (line: string) => void } = {}
): Promise<ClaimResult> {
  const ttl = opts.ttlSeconds ?? SOURCE_CLAIM_TTL_SECONDS;
  const chunk = opts.chunk ?? SOURCE_CLAIM_CHUNK;
  const log = opts.log ?? ((line: string) => console.log(line));
  const claimed = new Set<string>();
  const unique = Array.from(new Set(sourceIds.filter((id) => typeof id === 'string' && id.trim())));
  let degraded = false;

  for (let i = 0; i < unique.length; i += chunk) {
    const batch = unique.slice(i, i + chunk);
    try {
      const { data, error } = await supabase.rpc('ingest_claim_sources', {
        p_sources: batch,
        p_run: runId,
        p_lane: SOURCE_CLAIM_LANE,
        p_ttl_seconds: ttl,
      });
      if (error) throw new Error(error.message || 'ingest_claim_sources failed');
      if (!Array.isArray(data)) throw new Error('ingest_claim_sources returned no rows');
      for (const id of data as string[]) claimed.add(String(id));
    } catch (err) {
      degraded = true;
      for (const id of batch) claimed.add(id);
      log(`   ⚠️ [Source Claims] ${(err as Error)?.message || err}: ${batch.length} board(s) proceed unclaimed`);
    }
  }

  const heldByOtherLane = unique.length - (degraded ? 0 : claimed.size);
  return { claimed, degraded, heldByOtherLane };
}

/**
 * Release what this run holds and record the visit. A release by a run that does not hold the claim is a no-op in the
 * database, so a run whose claim expired mid-flight cannot stamp a visit it did not make. Never throws.
 */
export async function releaseSources(
  supabase: { rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { message?: string } | null }> },
  sourceIds: string[],
  runId: string,
  opts: { chunk?: number; log?: (line: string) => void } = {}
): Promise<number> {
  const chunk = opts.chunk ?? SOURCE_CLAIM_CHUNK;
  const log = opts.log ?? ((line: string) => console.log(line));
  const unique = Array.from(new Set(sourceIds.filter((id) => typeof id === 'string' && id.trim())));
  let released = 0;

  for (let i = 0; i < unique.length; i += chunk) {
    const batch = unique.slice(i, i + chunk);
    try {
      const { data, error } = await supabase.rpc('ingest_release_sources', { p_sources: batch, p_run: runId });
      if (error) throw new Error(error.message || 'ingest_release_sources failed');
      released += Number(data ?? 0);
    } catch (err) {
      log(`   ⚠️ [Source Claims] release failed for ${batch.length} board(s): ${(err as Error)?.message || err}`);
    }
  }
  return released;
}
