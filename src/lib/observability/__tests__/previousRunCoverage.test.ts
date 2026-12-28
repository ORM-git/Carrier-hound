import { describe, expect, it } from 'vitest';
import { buildRunCoverage, readCycleProgress, type CycleProgress } from '../sourceHealth';

/** The file keeps its old name because the read it pins is the same read under a wider name (28 Dec 2026): it returns
 *  the previous fires of this cycle rather than one row's coverage, because the coverage counter is now built from what
 *  each of the cycle's runs recorded about its own shard. */

/** A stand-in for the Supabase query chain readCycleProgress uses, over a fixed row set.
 *
 *  It applies the filters it is handed, so a read that does not filter returns the newest row by started_at -
 *  which is exactly the production defect: at finish time the newest row is the fire's own start row. The test
 *  would pass against a read that ignored its filter, so the fake is the thing that makes the filter load-bearing.
 *
 *  It is awaitable as well as maybeSingle, because the read takes a small page of earlier rows and walks it: a read
 *  that returns only the newest row cannot see past an interleaved row from the other lane, or past the newest row of
 *  the cycle it has to count.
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

/**
 * A TypeScript-lane row.
 *
 * `complete` is the shard's own record of whether it finished its slice, and it is written only when the caller says
 * so: a row from before the field existed carries no `shard_progress` at all, and an absent record must count as
 * nothing rather than as a completion.
 */
const row = (
  startedAt: string,
  cycleId: string,
  coveredShards: number[],
  inFlight: boolean,
  complete?: boolean
) => ({
  started_at: startedAt,
  per_source_counts: {
    coverage: {
      cycle_id: cycleId,
      shard_id: coveredShards[0],
      covered_shards: coveredShards,
      total_shards_in_cycle: 12,
      expected_shards: 1,
      ...(typeof complete === 'boolean' ? { shard_progress: { shard_id: coveredShards[0], complete } } : {}),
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
const PREVIOUS = row('2026-12-15T00:08:44.146Z', '49426091074-1', [0], false, true);

const CYCLES = 12;

/** What a built row hands the next fire: the same three facts the reader produces from the table. */
const progressOf = (coverage: any): CycleProgress => ({
  cycleId: String(coverage.cycle_id),
  attempted: coverage.covered_shards ?? [],
  completed: coverage.completed_shards ?? [],
});

describe('readCycleProgress', () => {
  it('returns the previous fire, never the finishing run\'s own start row', async () => {
    const supabase = fakeIngestRuns([OWN, PREVIOUS]);
    const previous = await readCycleProgress(supabase, OWN.started_at, CYCLES);
    expect(previous?.cycleId).toBe('49426091074-1');
    expect(previous?.attempted).toEqual([0]);
    expect(previous?.completed).toEqual([0]);
  });

  it('feeds buildRunCoverage a cycle that advances instead of restarting', async () => {
    const supabase = fakeIngestRuns([OWN, PREVIOUS]);
    const previous = await readCycleProgress(supabase, OWN.started_at, CYCLES);
    const coverage = buildRunCoverage({
      cycleId: '49445552250-1',
      shardId: 1,
      totalShards: 12,
      isScheduledRun: true,
      coveredShards: [1],
      shardStartedAt: OWN.started_at,
      shardComplete: true,
      previousCycle: previous,
    });
    expect(coverage.cycle_id).toBe('49426091074-1');
    expect(coverage.covered_shards).toEqual([0, 1]);
    // Two shards finished: shard 0 before this fire, shard 1 during it. The counter is completions, not declarations.
    expect(coverage.completed_shards).toEqual([0, 1]);
    expect(coverage.shards_completed).toBe(2);
    expect(coverage.shards_remaining).toBe(10);
  });

  it('counts a shard whose run says it did not finish as attempted and not completed', async () => {
    const supabase = fakeIngestRuns([OWN, row('2026-12-15T00:08:44.146Z', '49426091074-1', [0], false, false)]);
    const previous = await readCycleProgress(supabase, OWN.started_at, CYCLES);
    expect(previous?.attempted).toEqual([0]);
    expect(previous?.completed).toEqual([]);
  });

  it('counts a row with no shard_progress record as nothing rather than as a completion', async () => {
    // Every row written before 28 Dec looks like this, and the counter has to stay honest about them.
    const bare = {
      started_at: PREVIOUS.started_at,
      per_source_counts: {
        coverage: {
          cycle_id: '49426091074-1',
          shard_id: 0,
          covered_shards: [0],
          total_shards_in_cycle: 12,
          expected_shards: 1,
        },
      },
    };
    const supabase = fakeIngestRuns([OWN, bare]);
    const previous = await readCycleProgress(supabase, OWN.started_at, CYCLES);
    expect(previous?.completed).toEqual([]);
  });

  it('starts a new cycle when nothing earlier has run', async () => {
    const supabase = fakeIngestRuns([OWN]);
    const previous = await readCycleProgress(supabase, OWN.started_at, CYCLES);
    expect(previous).toBeNull();
    const coverage = buildRunCoverage({
      cycleId: '49445552250-1',
      shardId: 1,
      totalShards: 12,
      isScheduledRun: true,
      coveredShards: [1],
      shardStartedAt: OWN.started_at,
      previousCycle: previous,
    });
    expect(coverage.cycle_id).toBe('49445552250-1');
    expect(coverage.covered_shards).toEqual([1]);
    // No shardComplete: this is the row a fire writes when it starts, and nothing has finished yet.
    expect(coverage.shards_remaining).toBe(12);
  });

  it('resolves null when the read fails, so a run keeps its own cycle instead of throwing', async () => {
    const supabase = fakeIngestRuns([OWN, PREVIOUS], { throws: true });
    await expect(readCycleProgress(supabase, OWN.started_at, CYCLES)).resolves.toBeNull();
  });
});

/**
 * The counter is derived from `shard_progress.complete`, not from the shards the cycle set out to cover (28 Dec 2026).
 *
 * Every fire on 27 Dec ended at the deadline at 101.5-104.9 minutes, so no shard finished its slice - and the counter
 * still advanced on every one of them, because it counted what each fire had DECLARED. A cycle of twelve such fires
 * read "0 remaining" with nothing covered. These cells are the ones that would have caught it.
 */
describe('coverage counts finished shards, not declared ones', () => {
  const deadlineFire = (shard: number, previousCycle: CycleProgress | null, cycleId = `run-${shard}-1`) =>
    buildRunCoverage({
      cycleId,
      shardId: shard,
      totalShards: 12,
      isScheduledRun: true,
      coveredShards: [shard],
      shardStartedAt: '2026-12-27T11:00:00.000Z',
      shardComplete: false,
      previousCycle,
    });

  it('does not advance the counter on a fire that stopped on the deadline', () => {
    const first = deadlineFire(0, null);
    expect(first.covered_shards).toEqual([0]);
    expect(first.completed_shards).toEqual([]);
    expect(first.shards_completed).toBe(0);
    expect(first.shards_remaining).toBe(12);
  });

  it('still reads twelve remaining after twelve fires that each stopped on the deadline', () => {
    let previous: CycleProgress | null = null;
    let last: any = null;
    for (let shard = 0; shard < 12; shard += 1) {
      last = deadlineFire(shard, previous, 'run-0-1');
      previous = progressOf(last);
    }
    expect(last.cycle_id).toBe('run-0-1');
    expect(last.covered_shards).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    expect(last.completed_shards).toEqual([]);
    expect(last.shards_remaining).toBe(12);
    // The cycle closed without finishing anything, and the next fire's row has to say so: the counter resets per cycle
    // and would otherwise be the only trace.
    const next = deadlineFire(0, previous, 'run-1-1');
    expect(next.cycle_id).toBe('run-1-1');
    expect(next.cycle_closed_incomplete).toBe(true);
  });

  it('advances only by the shards that actually finished', () => {
    const finished = buildRunCoverage({
      cycleId: 'run-0-1',
      shardId: 0,
      totalShards: 12,
      isScheduledRun: true,
      coveredShards: [0],
      shardStartedAt: '2026-12-27T09:00:00.000Z',
      shardComplete: true,
    });
    const deadline = deadlineFire(1, progressOf(finished), 'run-0-1');
    expect(deadline.completed_shards).toEqual([0]);
    expect(deadline.shards_remaining).toBe(11);
    expect(deadline.cycle_closed_incomplete).toBeUndefined();
  });

  it('reports the completion estimate from the finished count, so it does not promise a cycle that is not moving', () => {
    const first = deadlineFire(0, null);
    // Twelve shards at the measured 64.1 minutes each is the whole cycle's span from this fire's start, unshortened by
    // a shard that never finished.
    const started = Date.parse('2026-12-27T11:00:00.000Z');
    expect(Date.parse(String(first.cycle_completes_at_estimate))).toBe(started + 12 * 64.1 * 60_000);
    const done = buildRunCoverage({
      cycleId: 'run-0-1',
      shardId: 0,
      totalShards: 12,
      isScheduledRun: true,
      coveredShards: [0],
      shardStartedAt: '2026-12-27T11:00:00.000Z',
      shardComplete: true,
    });
    expect(Date.parse(String(done.cycle_completes_at_estimate))).toBe(started + 11 * 64.1 * 60_000);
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
  const TS_PREVIOUS = row('2026-12-15T04:18:49.638Z', '49445552250-1', [1, 2], false, true);
  const TS_OWN = row('2026-12-15T06:08:28.167Z', '49476599160-1', [3], true);

  it('is skipped, so a fire between two Python runs still carries its own cycle', async () => {
    const supabase = fakeIngestRuns([TS_OWN, PYTHON, TS_PREVIOUS]);
    const previous = await readCycleProgress(supabase, TS_OWN.started_at, CYCLES);
    expect(previous?.cycleId).toBe('49445552250-1');
    const coverage = buildRunCoverage({
      cycleId: '49476599160-1',
      shardId: 3,
      totalShards: 12,
      isScheduledRun: true,
      coveredShards: [3],
      shardStartedAt: TS_OWN.started_at,
      shardComplete: true,
      previousCycle: previous,
    });
    expect(coverage.cycle_id).toBe('49445552250-1');
    expect(coverage.covered_shards).toEqual([1, 2, 3]);
    // Shard 1 finished on the previous row, shard 2 never said it did, and this fire finished shard 3. The Python row
    // contributes nothing to either set.
    expect(coverage.completed_shards).toEqual([1, 3]);
    expect(coverage.shards_remaining).toBe(10);
  });

  it('does not stop the search: a Python row alone leaves nothing to carry', async () => {
    const supabase = fakeIngestRuns([TS_OWN, PYTHON]);
    const previous = await readCycleProgress(supabase, TS_OWN.started_at, CYCLES);
    expect(previous).toBeNull();
    const coverage = buildRunCoverage({
      cycleId: '49476599160-1',
      shardId: 3,
      totalShards: 12,
      isScheduledRun: true,
      coveredShards: [3],
      shardStartedAt: TS_OWN.started_at,
      previousCycle: previous,
    });
    expect(coverage.cycle_id).toBe('49476599160-1');
    expect(coverage.covered_shards).toEqual([3]);
    // A fresh cycle with nothing finished yet: all twelve still to go. The 06:08Z fire's 9 came from continuing a
    // two-cohort Python cycle that had "covered" two shards of a twelve-shard rotation.
    expect(coverage.shards_remaining).toBe(12);
  });

  it('starts a fresh cycle at the boundary even with a Python row in between', async () => {
    // The previous TypeScript fire closed the cycle: all twelve shards covered. The next fire starts a new one,
    // and the Python row that ran in between must not be mistaken for the carry.
    const CLOSED = row('2026-12-15T04:18:49.638Z', '49445552250-1', [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], false, true);
    const supabase = fakeIngestRuns([TS_OWN, PYTHON, CLOSED]);
    const previous = await readCycleProgress(supabase, TS_OWN.started_at, CYCLES);
    expect(previous?.cycleId).toBe('49445552250-1');
    const coverage = buildRunCoverage({
      cycleId: '49476599160-1',
      shardId: 3,
      totalShards: 12,
      isScheduledRun: true,
      coveredShards: [3],
      shardStartedAt: TS_OWN.started_at,
      previousCycle: previous,
    });
    expect(coverage.cycle_id).toBe('49476599160-1');
    expect(coverage.covered_shards).toEqual([3]);
    expect(coverage.shards_remaining).toBe(12);
  });

  it('never counts a completion from the cycle before the anchor', async () => {
    // The anchor row is the newest fire of the current cycle and it finished nothing. The row before it belongs to the
    // previous cycle and did finish its shard; counting that would credit this cycle with work it never did.
    const CURRENT = row('2026-12-15T08:00:00.000Z', '49476599160-1', [4], false, false);
    const BEFORE = row('2026-12-15T06:00:00.000Z', '49445552250-1', [11], false, true);
    const supabase = fakeIngestRuns([CURRENT, BEFORE]);
    const previous = await readCycleProgress(supabase, '2026-12-15T09:00:00.000Z', CYCLES);
    expect(previous?.cycleId).toBe('49476599160-1');
    expect(previous?.attempted).toEqual([4]);
    expect(previous?.completed).toEqual([]);
  });
});
