import { describe, expect, it } from 'vitest';
import { buildRunCoverage, readPreviousRunCoverage } from '../sourceHealth';

/** A stand-in for the Supabase query chain readPreviousRunCoverage uses, over a fixed row set.
 *
 *  It applies the filters it is handed, so a read that does not filter returns the newest row by started_at -
 *  which is exactly the production defect: at finish time the newest row is the fire's own start row. The test
 *  would pass against a read that ignored its filter, so the fake is the thing that makes the filter load-bearing.
 *
 *  It is awaitable as well as maybeSingle, because the read takes a small page of earlier rows and picks the first
 *  one that belongs to this fire's lane: a read that returns only the newest row cannot see past an interleaved
 *  row from the other lane.
 */
function fakeIngestRuns(rows: any[], opts: { throws?: boolean } = {}) {
  return {
    from(table: string) {
      const filters: Array<(r: any) => boolean> = [];
      let orderKey = 'started_at';
      let ascending = false;
      let take = 1;
      const page = () => {
        if (opts.throws) throw new Error(`relation "${table}" does not exist`);
        return rows
          .filter((r) => filters.every((f) => f(r)))
          .sort((a, b) => (ascending ? 1 : -1) * (Date.parse(a[orderKey]) - Date.parse(b[orderKey])))
          .slice(0, take);
      };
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
        maybeSingle: async () => ({ data: page()[0] ?? null, error: null }),
        then: (resolve: any, reject: any) => {
          try {
            resolve({ data: page(), error: null });
          } catch (err) {
            reject(err);
          }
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

/** A row the Python pipeline wrote: its own two-cohort cycle scheme, and no total_shards_in_cycle at all. */
const pythonRow = (startedAt: string, cycleId: string, shardId: number) => ({
  started_at: startedAt,
  per_source_counts: {
    coverage: {
      cycle_id: cycleId,
      shard_id: shardId,
      expected_shards: 2,
      covered_shards: [0, 1],
    },
  },
});

const OWN = row('2026-12-15T02:18:45.521Z', '49445552250-1', [1], true);
const PREVIOUS = row('2026-12-15T00:08:44.146Z', '49426091074-1', [0], false);

const CYCLES = 12;

describe('readPreviousRunCoverage', () => {
  it('returns the previous fire, never the finishing run\'s own start row', async () => {
    const supabase = fakeIngestRuns([OWN, PREVIOUS]);
    const coverage = await readPreviousRunCoverage(supabase, OWN.started_at, CYCLES);
    expect(coverage?.cycle_id).toBe('49426091074-1');
    expect(coverage?.covered_shards).toEqual([0]);
  });

  it('feeds buildRunCoverage a cycle that advances instead of restarting', async () => {
    const supabase = fakeIngestRuns([OWN, PREVIOUS]);
    const previous = await readPreviousRunCoverage(supabase, OWN.started_at, CYCLES);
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
    const previous = await readPreviousRunCoverage(supabase, OWN.started_at, CYCLES);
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
    await expect(readPreviousRunCoverage(supabase, OWN.started_at, CYCLES)).resolves.toBeNull();
  });
});

/**
 * The two lanes write into the same column with different cycle schemes: the TypeScript fire claims twelve
 * shards and records total_shards_in_cycle, the Python pipeline claims two cohorts and records expected_shards.
 *
 * Production, 15 Dec: the 06:08Z fire read the newest earlier row, which was the Python lane's 05:32Z row
 * (cycle 49471569099-python, covered [0,1]), and continued that cycle instead of the fire's own. It recorded
 * cycle 49471569099-python with covered [0,1,3] where the carry should have produced 49445552250-1 with
 * [1,2,3]. The shard count was right by arithmetic and the identity was wrong, which is the kind of wrong that
 * looks right on a dashboard.
 */
describe('a row from the other lane', () => {
  const PYTHON = pythonRow('2026-12-15T05:32:27.355Z', '49471569099-python', 0);
  const TS_PREVIOUS = row('2026-12-15T04:18:49.638Z', '49445552250-1', [1, 2], false);
  const TS_OWN = row('2026-12-15T06:08:28.167Z', '49476599160-1', [3], true);

  it('is skipped, so a fire between two Python runs still carries its own cycle', async () => {
    const supabase = fakeIngestRuns([TS_OWN, PYTHON, TS_PREVIOUS]);
    const previous = await readPreviousRunCoverage(supabase, TS_OWN.started_at, CYCLES);
    expect(previous?.cycle_id).toBe('49445552250-1');
    const coverage = buildRunCoverage({
      cycleId: '49476599160-1',
      shardId: 3,
      totalShards: 12,
      isScheduledRun: true,
      coveredShards: [3],
      shardStartedAt: TS_OWN.started_at,
      previousCoverage: previous,
    });
    expect(coverage.cycle_id).toBe('49445552250-1');
    expect(coverage.covered_shards).toEqual([1, 2, 3]);
    expect(coverage.shards_remaining).toBe(9);
  });

  it('does not stop the search: a Python row alone leaves nothing to carry', async () => {
    const supabase = fakeIngestRuns([TS_OWN, PYTHON]);
    const previous = await readPreviousRunCoverage(supabase, TS_OWN.started_at, CYCLES);
    expect(previous).toBeNull();
    const coverage = buildRunCoverage({
      cycleId: '49476599160-1',
      shardId: 3,
      totalShards: 12,
      isScheduledRun: true,
      coveredShards: [3],
      shardStartedAt: TS_OWN.started_at,
      previousCoverage: previous,
    });
    expect(coverage.cycle_id).toBe('49476599160-1');
    expect(coverage.covered_shards).toEqual([3]);
    // A fresh cycle with one shard covered: eleven still to go. The 06:08Z fire's 9 came from continuing a
    // two-cohort Python cycle that had "covered" two shards of a twelve-shard rotation.
    expect(coverage.shards_remaining).toBe(11);
  });

  it('starts a fresh cycle at the boundary even with a Python row in between', async () => {
    // The previous TypeScript fire closed the cycle: all twelve shards covered. The next fire starts a new one,
    // and the Python row that ran in between must not be mistaken for the carry.
    const CLOSED = row('2026-12-15T04:18:49.638Z', '49445552250-1', [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], false);
    const supabase = fakeIngestRuns([TS_OWN, PYTHON, CLOSED]);
    const previous = await readPreviousRunCoverage(supabase, TS_OWN.started_at, CYCLES);
    expect(previous?.cycle_id).toBe('49445552250-1');
    const coverage = buildRunCoverage({
      cycleId: '49476599160-1',
      shardId: 3,
      totalShards: 12,
      isScheduledRun: true,
      coveredShards: [3],
      shardStartedAt: TS_OWN.started_at,
      previousCoverage: previous,
    });
    expect(coverage.cycle_id).toBe('49476599160-1');
    expect(coverage.covered_shards).toEqual([3]);
    expect(coverage.shards_remaining).toBe(11);
  });
});
