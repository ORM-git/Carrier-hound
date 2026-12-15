import { describe, expect, it } from 'vitest';
import { buildRunCoverage, readPreviousRunCoverage } from '../sourceHealth';

/** A stand-in for the Supabase query chain readPreviousRunCoverage uses, over a fixed row set.
 *
 *  It applies the filters it is handed, so a read that does not filter returns the newest row by started_at -
 *  which is exactly the production defect: at finish time the newest row is the fire's own start row. The test
 *  would pass against a read that ignored its filter, so the fake is the thing that makes the filter load-bearing.
 */
function fakeIngestRuns(rows: any[], opts: { throws?: boolean } = {}) {
  return {
    from(table: string) {
      const filters: Array<(r: any) => boolean> = [];
      let orderKey = 'started_at';
      let ascending = false;
      let take = 1;
      const api: any = {
        select: () => api,
        order: (key: string, o?: { ascending?: boolean }) => {
          orderKey = key;
          ascending = Boolean(o?.ascending);
          return api;
        },
        limit: (n: number) => {
          take = n;
          return api;
        },
        lt: (key: string, value: any) => {
          filters.push((r) => Date.parse(r[key]) < Date.parse(value));
          return api;
        },
        eq: (key: string, value: any) => {
          filters.push((r) => r[key] === value);
          return api;
        },
        maybeSingle: async () => {
          if (opts.throws) throw new Error(`relation "${table}" does not exist`);
          const out = rows
            .filter((r) => filters.every((f) => f(r)))
            .sort((a, b) => (ascending ? 1 : -1) * (Date.parse(a[orderKey]) - Date.parse(b[orderKey])))
            .slice(0, take);
          return { data: out[0] ?? null, error: null };
        },
      };
      return api;
    },
  };
}

const row = (startedAt: string, cycleId: string, coveredShards: number[], inFlight: boolean) => ({
  started_at: startedAt,
  per_source_counts: {
    coverage: {
      cycle_id: cycleId,
      shard_id: coveredShards[0],
      covered_shards: coveredShards,
      total_shards_in_cycle: 12,
      expected_shards: 1,
      ...(inFlight ? { in_flight: true } : {}),
    },
  },
});

const OWN = row('2026-12-15T02:18:45.521Z', '49445552250-1', [1], true);
const PREVIOUS = row('2026-12-15T00:08:44.146Z', '49426091074-1', [0], false);

describe('readPreviousRunCoverage', () => {
  it('returns the previous fire, never the finishing run\'s own start row', async () => {
    const supabase = fakeIngestRuns([OWN, PREVIOUS]);
    const coverage = await readPreviousRunCoverage(supabase, OWN.started_at);
    expect(coverage?.cycle_id).toBe('49426091074-1');
    expect(coverage?.covered_shards).toEqual([0]);
  });

  it('feeds buildRunCoverage a cycle that advances instead of restarting', async () => {
    const supabase = fakeIngestRuns([OWN, PREVIOUS]);
    const previous = await readPreviousRunCoverage(supabase, OWN.started_at);
    const coverage = buildRunCoverage({
      cycleId: '49445552250-1',
      shardId: 1,
      totalShards: 12,
      isScheduledRun: true,
      coveredShards: [1],
      shardStartedAt: OWN.started_at,
      previousCoverage: previous,
    });
    expect(coverage.cycle_id).toBe('49426091074-1');
    expect(coverage.covered_shards).toEqual([0, 1]);
    expect(coverage.shards_remaining).toBe(10);
  });

  it('starts a new cycle when nothing earlier has run', async () => {
    const supabase = fakeIngestRuns([OWN]);
    const previous = await readPreviousRunCoverage(supabase, OWN.started_at);
    expect(previous).toBeNull();
    const coverage = buildRunCoverage({
      cycleId: '49445552250-1',
      shardId: 1,
      totalShards: 12,
      isScheduledRun: true,
      coveredShards: [1],
      shardStartedAt: OWN.started_at,
      previousCoverage: previous,
    });
    expect(coverage.cycle_id).toBe('49445552250-1');
    expect(coverage.covered_shards).toEqual([1]);
    expect(coverage.shards_remaining).toBe(11);
  });

  it('resolves null when the read fails, so a run keeps its own cycle instead of throwing', async () => {
    const supabase = fakeIngestRuns([OWN, PREVIOUS], { throws: true });
    await expect(readPreviousRunCoverage(supabase, OWN.started_at)).resolves.toBeNull();
  });
});
