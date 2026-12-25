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
  GITHUB_CLOSE_MIN_AGE_MINUTES,
  STALE_RUN_CLOSE_HOURS,
} from './ingest';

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

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => { console.error(err); process.exit(1); });
