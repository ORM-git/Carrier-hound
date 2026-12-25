/**
 * A fire that is skipped must not burn a shard.
 *
 * On 25 Dec 2026 six of twelve shards went unrun in one cycle while the run number kept advancing, because the
 * index was `run_number % 12` and a skipped fire consumes a run number without fetching anything. The chooser
 * below takes the shard whose newest completed run is oldest, so a skipped fire changes nothing.
 *
 * Cells that bite: give the same rows in a different order and the answer must not move (determinism); a shard
 * that never ran must win over every shard that did; a running row must not count as coverage; and an empty or
 * unreadable answer must fall back to the run-number rotation rather than stopping the crawl.
 *
 * Run: npx tsx scripts/test-ingest-shard-choice.ts
 */
import { chooseShard, shardIdFromRunRow } from './ingest-shard-choice.mjs';

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) { passed++; console.log(`PASS ${name}`); }
  else { failed++; console.error(`FAIL ${name}${detail === undefined ? '' : ` -> ${JSON.stringify(detail)}`}`); }
}

const row = (shard_id: number | null, finished_at: string | null, status = 'success') => ({ shard_id, finished_at, status });
const ALL = (at: string) => Array.from({ length: 12 }, (_, i) => row(i, at));

// 1. every shard ran except one, at the same time: the missing one goes next
{
  const runs = ALL('2026-12-25T00:00:00Z').filter((r) => r.shard_id !== 7);
  const got = chooseShard({ shards: 12, runNumber: 100, recentRuns: runs });
  check('a shard that never ran goes first', got.shard === 7, got);
  check('and the reason says so', /never run/.test(got.reason), got.reason);
}

// 2. the stalest shard wins when every shard has run
{
  const runs = ALL('2026-12-25T00:00:00Z');
  runs[3] = row(3, '2026-12-24T00:00:00Z');
  const got = chooseShard({ shards: 12, runNumber: 100, recentRuns: runs });
  check('the oldest completed shard goes next', got.shard === 3, got);
}

// 3. order of the rows does not change the answer
{
  const runs = ALL('2026-12-25T00:00:00Z');
  runs[5] = row(5, '2026-12-24T06:00:00Z');
  const a = chooseShard({ shards: 12, runNumber: 1, recentRuns: runs });
  const b = chooseShard({ shards: 12, runNumber: 1, recentRuns: [...runs].reverse() });
  check('the same rows in any order give the same shard', a.shard === b.shard, { a, b });
}

// 4. a running row is not coverage
{
  const runs = ALL('2026-12-25T00:00:00Z');
  runs[9] = row(9, '2026-12-26T00:00:00Z', 'running');
  const got = chooseShard({ shards: 12, runNumber: 100, recentRuns: runs });
  check('a running shard does not count as the freshest', got.shard !== 9, got);
}

// 5. a skipped fire cannot burn a shard: the same rows twice in a row give the same shard
{
  const runs = ALL('2026-12-25T00:00:00Z').filter((r) => r.shard_id !== 2);
  const first = chooseShard({ shards: 12, runNumber: 10, recentRuns: runs });
  const second = chooseShard({ shards: 12, runNumber: 11, recentRuns: runs });
  check('an unchanged set of runs gives an unchanged shard, whatever the run number did',
    first.shard === 2 && second.shard === 2, { first, second });
}

// 6. fail-open
{
  const got = chooseShard({ shards: 12, runNumber: 37, recentRuns: [] });
  check('no rows falls back to the run-number rotation', got.shard === 37 % 12, got);
  const junk = chooseShard({ shards: 12, runNumber: 37, recentRuns: [row(null, null), { shard_id: 99 }, null as any] });
  check('junk rows fall back rather than throwing', junk.shard === 37 % 12, junk);
}

// 7. the coverage shape
{
  check('shard id from coverage', shardIdFromRunRow({ coverage: { shard_id: 4 } }) === 4);
  check('shard id from per_source_counts.coverage', shardIdFromRunRow({ per_source_counts: { coverage: { shard_id: 6 } } }) === 6);
  check('no shard id is null, never 0', shardIdFromRunRow({}) === null);
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
