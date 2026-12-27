/**
 * A run killed mid-flight leaves its ingest_runs row saying `running`, and age is the one thing that kill does
 * not leave behind: the 00:18 row on 24 Dec still read `running` with `finished_at: null` ninety minutes after
 * its job had ended, and it blocked the 07:45 sample trigger, which waits on "no ingest_runs row running".
 *
 * The fix asks GitHub, which is the authority on whether a run is alive, and closes only what GitHub says is
 * over. The cells below are the ones that bite:
 *   - a concluded run is closed without waiting three hours (delete the sweep and this fails);
 *   - an in-progress run is never closed, however old (this is the "no fire gets cancelled on a suspicion" rule);
 *   - a row with no cycle id, or an API that will not answer, is left to the existing 3-hour sweep (delete the
 *     fallback and a missing token would silently stop closing anything);
 *   - the 3-hour constant is untouched - this adds a signal, it does not lower the bar.
 *
 * Run: npx tsx scripts/test-ingest-cancelled-run-close.ts
 */
import {
  closeRunsGithubSaysAreOver,
  runIdFromCycleId,
  runIdFromRowCoverage,
  fireRunId,
  fireRunAttempt,
  GITHUB_CLOSE_MIN_AGE_MINUTES,
  STALE_RUN_CLOSE_HOURS,
} from './ingest';
import { buildRunCoverage } from '../src/lib/observability/sourceHealth';

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) { passed++; console.log(`PASS ${name}`); }
  else { failed++; console.error(`FAIL ${name}${detail === undefined ? '' : ` -> ${JSON.stringify(detail)}`}`); }
}

const NOW = new Date('2026-12-24T12:00:00.000Z');
const minutesAgo = (m: number) => new Date(NOW.getTime() - m * 60_000).toISOString();

/** A fake ingest_runs table: rows for the select, and every update recorded. */
function fakeIngestRuns(rows: Array<Record<string, unknown>>) {
  const updates: Array<{ patch: Record<string, unknown>; id: unknown }> = [];
  const client: any = {
    from() {
      return {
        select() { return this; },
        eq() { return this; },
        lt() { return this; },
        update(patch: Record<string, unknown>) {
          const state = { patch, id: undefined as unknown };
          return {
            eq(col: string, value: unknown) { if (col === 'id') state.id = value; return this; },
            select() { return this; },
            then(resolve: any) { updates.push(state); return Promise.resolve({ data: null, error: null }).then(resolve); },
          };
        },
        then(resolve: any) { return Promise.resolve({ data: rows, error: null }).then(resolve); },
      };
    },
  };
  return { client, updates };
}

/** A GitHub that answers with the given run states, keyed by run id. */
function fakeGithub(states: Record<string, any>, opts: { fail?: boolean } = {}) {
  const asked: string[] = [];
  const impl: any = async (url: string) => {
    const id = url.split('/').pop() as string;
    asked.push(id);
    if (opts.fail) throw new Error('network down');
    const state = states[id];
    if (!state) return { ok: false, status: 404, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => state };
  };
  return { impl, asked };
}

async function main() {
  // 1. the cycle id carries the run id, and nothing else is guessed
  check('run id from a cycle id', runIdFromCycleId('51601237496-1') === '51601237496');
  check('a cycle id with no attempt still gives the run id', runIdFromCycleId('51601237496') === '51601237496');
  check('a non-numeric cycle id gives null', runIdFromCycleId('cycle-2026-12-24T00:18:00Z') === null);
  check('a missing cycle id gives null', runIdFromCycleId(undefined) === null);
  check('the 3-hour sweep is untouched', STALE_RUN_CLOSE_HOURS === 3);
  check('a row younger than the minimum age is never asked about', GITHUB_CLOSE_MIN_AGE_MINUTES >= 10);

  // 2. a concluded run is closed now, not in three hours
  {
    const row = { id: 'row-cancelled', started_at: minutesAgo(86), per_source_counts: { coverage: { cycle_id: '51601237496-1' } } };
    const { client, updates } = fakeIngestRuns([row]);
    const gh = fakeGithub({ '51601237496': { status: 'completed', conclusion: 'cancelled', updated_at: minutesAgo(85) } });
    const closed = await closeRunsGithubSaysAreOver(client, NOW, { tableKnown: true, repo: 'o/r', token: 't', fetchImpl: gh.impl });
    check('a cancelled run is closed after 86 minutes, not 180', closed === 1, closed);
    check('it is closed as failed with GitHub\'s conclusion written down',
      updates[0]?.patch?.status === 'failed' && String(updates[0]?.patch?.error).includes('cancelled'), updates[0]);
    check('it is finished at GitHub\'s own conclusion time',
      updates[0]?.patch?.finished_at === minutesAgo(85), updates[0]?.patch?.finished_at);
  }

  // 3. a live run is never closed, however old - absence of activity is not death
  {
    const row = { id: 'row-live', started_at: minutesAgo(200), per_source_counts: { coverage: { cycle_id: '51600000001-1' } } };
    const { client, updates } = fakeIngestRuns([row]);
    const gh = fakeGithub({ '51600000001': { status: 'in_progress', conclusion: null, updated_at: minutesAgo(1) } });
    const closed = await closeRunsGithubSaysAreOver(client, NOW, { tableKnown: true, repo: 'o/r', token: 't', fetchImpl: gh.impl });
    check('a run GitHub says is in progress is left alone at 200 minutes old', closed === 0 && updates.length === 0, { closed });
  }

  // 4. no run id: the 3-hour sweep stays the judge
  {
    const row = { id: 'row-noid', started_at: minutesAgo(300), per_source_counts: { coverage: { cycle_id: 'cycle-abc' } } };
    const { client, updates } = fakeIngestRuns([row]);
    const gh = fakeGithub({});
    const closed = await closeRunsGithubSaysAreOver(client, NOW, { tableKnown: true, repo: 'o/r', token: 't', fetchImpl: gh.impl });
    check('a row without a run id is not closed here and not asked about', closed === 0 && gh.asked.length === 0 && updates.length === 0);
  }

  // 5. an API that will not answer leaves the row to the sweep
  {
    const row = { id: 'row-api', started_at: minutesAgo(90), per_source_counts: { coverage: { cycle_id: '51601237497-1' } } };
    const { client, updates } = fakeIngestRuns([row]);
    const gh = fakeGithub({}, { fail: true });
    const closed = await closeRunsGithubSaysAreOver(client, NOW, { tableKnown: true, repo: 'o/r', token: 't', fetchImpl: gh.impl });
    check('a failing GitHub call closes nothing', closed === 0 && updates.length === 0);
  }

  // 6. a 404 for an unknown run is unknown, not "over"
  {
    const row = { id: 'row-404', started_at: minutesAgo(90), per_source_counts: { coverage: { cycle_id: '51999999999-1' } } };
    const { client, updates } = fakeIngestRuns([row]);
    const gh = fakeGithub({});
    const closed = await closeRunsGithubSaysAreOver(client, NOW, { tableKnown: true, repo: 'o/r', token: 't', fetchImpl: gh.impl });
    check('an unknown run id closes nothing', closed === 0 && updates.length === 0);
  }

  // 7. no table, no client, no work
  {
    const gh = fakeGithub({});
    const closed = await closeRunsGithubSaysAreOver(null, NOW, { repo: 'o/r', token: 't', fetchImpl: gh.impl });
    check('no client is a no-op, not a throw', closed === 0 && gh.asked.length === 0);
  }

  // 8. The row's own fire wins over the cycle id (27 Dec 2026).
  //
  // cycle_id is the CYCLE's id: buildRunCoverage keeps the previous fire's while the rotation has shards left, so one
  // id spans about eleven fires over twenty-one hours. Asking GitHub about that id asks about the fire that OPENED the
  // cycle - one that ended hours ago and is completed - so the row used to be closed with another fire's updated_at
  // and a reason naming a run that had nothing to do with it. Measured on 26-27 Dec: eleven carry shards, one id.
  {
    const row = {
      id: 'row-carry',
      started_at: minutesAgo(120),
      per_source_counts: { coverage: { cycle_id: '51901927082-1', github_run_id: '52026305813', shard_id: 11 } },
    };
    const { client, updates } = fakeIngestRuns([row]);
    const gh = fakeGithub({
      '52026305813': { status: 'completed', conclusion: 'success', updated_at: minutesAgo(119) },
      '51901927082': { status: 'completed', conclusion: 'success', updated_at: minutesAgo(2000) },
    });
    const closed = await closeRunsGithubSaysAreOver(client, NOW, { tableKnown: true, repo: 'o/r', token: 't', fetchImpl: gh.impl });
    check('the row is closed against its own fire, not the cycle it joined', gh.asked.length === 1 && gh.asked[0] === '52026305813', gh.asked);
    check('so its finish time is its own fire\'s', updates[0]?.patch?.finished_at === minutesAgo(119), updates[0]?.patch?.finished_at);
    check('and it still closes', closed === 1, closed);
  }

  // 9. The fallback is real: a row written before the field closes exactly as it always did.
  {
    const row = { id: 'row-old', started_at: minutesAgo(120), per_source_counts: { coverage: { cycle_id: '51601237496-1' } } };
    const { client, updates } = fakeIngestRuns([row]);
    const gh = fakeGithub({ '51601237496': { status: 'completed', conclusion: 'cancelled', updated_at: minutesAgo(119) } });
    const closed = await closeRunsGithubSaysAreOver(client, NOW, { tableKnown: true, repo: 'o/r', token: 't', fetchImpl: gh.impl });
    check('a row without the field still falls back to its cycle id', gh.asked.length === 1 && gh.asked[0] === '51601237496', gh.asked);
    check('and closes as it did before the field existed', closed === 1 && updates[0]?.patch?.status === 'failed', { closed });
  }

  // 10. A malformed field is not a run id, and does not become one.
  {
    const row = {
      id: 'row-junk',
      started_at: minutesAgo(120),
      per_source_counts: { coverage: { cycle_id: '51601237496-1', github_run_id: 'not-a-run-id' } },
    };
    const { client } = fakeIngestRuns([row]);
    const gh = fakeGithub({ '51601237496': { status: 'completed', conclusion: 'cancelled', updated_at: minutesAgo(119) } });
    await closeRunsGithubSaysAreOver(client, NOW, { tableKnown: true, repo: 'o/r', token: 't', fetchImpl: gh.impl });
    check('a junk field is ignored and the cycle id is used', gh.asked[0] === '51601237496', gh.asked);
    check('and the reader never returns junk as a run id', runIdFromRowCoverage(row as any) === null);
  }

  // 11. The writer puts the fire's own identity on the row, and invents nothing outside Actions.
  {
    const covered = buildRunCoverage({
      cycleId: '51901927082-1', shardId: 11, totalShards: 12, isScheduledRun: true,
      coveredShards: [11], shardStartedAt: '2026-12-27T00:19:28.000Z',
      githubRunId: '52026305813', githubRunAttempt: '1',
    });
    check('the coverage names the fire beside the cycle it joined',
      covered.github_run_id === '52026305813' && covered.cycle_id === '51901927082-1', covered);
    check('and its attempt', covered.github_run_attempt === '1', covered.github_run_attempt);
    const bare = buildRunCoverage({ cycleId: 'x-1', shardId: 0, totalShards: 12, isScheduledRun: true, coveredShards: [0] });
    check('a run outside Actions carries no invented id', !('github_run_id' in bare) && !('github_run_attempt' in bare), bare);
    check('the environment readers refuse anything that is not a run id',
      fireRunId({ GITHUB_RUN_ID: '52026305813' } as any) === '52026305813' &&
      fireRunId({ GITHUB_RUN_ID: 'local' } as any) === null &&
      fireRunId({} as any) === null &&
      fireRunAttempt({ GITHUB_RUN_ATTEMPT: '2' } as any) === '2' &&
      fireRunAttempt({} as any) === null);
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => { console.error(err); process.exit(1); });
