/**
 * The deadline watchdog (22 Dec): a run that hangs past the deadline must leave a row that says so, not a row that
 * says `running` until someone reads it as work in progress.
 *
 * The deadline only stops the NEXT source from starting - a source in flight is fetched, written and counted - so the
 * watchdog fires after the deadline, not at it, and the source it names is the last one started.
 *
 * Run: npx tsx scripts/test-run-watchdog.ts
 */
import { recordIngestRun, runRecordCompletion, runWatchdogDelayMs, runWatchdogNote, __setIngestRunsCapabilityForTests } from './ingest';

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) { passed++; console.log(`PASS ${name}`); }
  else { failed++; console.error(`FAIL ${name}${detail === undefined ? '' : ` -> ${JSON.stringify(detail)}`}`); }
}

/** Captures the row recordIngestRun would write, and answers the coverage read it makes first. */
function captureClient() {
  const captured: { inserted?: any; updated?: any } = {};
  const chain: any = {};
  const pass = () => chain;
  Object.assign(chain, {
    select: pass, order: pass, limit: pass, eq: pass, lt: pass, gte: pass, lte: pass, in: pass, is: pass,
    insert: async (rows: any[]) => { captured.inserted = rows[0]; return { error: null }; },
    update: (row: any) => { captured.updated = row; return chain; },
    then: (resolve: (v: any) => any) => resolve({ data: [], error: null }),
  });
  return { client: { from: () => chain }, captured };
}

/**
 * The client parameter recordIngestRun takes, named once. The stub implements the calls the function makes and nothing
 * else, so it is narrowed to that contract at the boundary rather than typed loosely and used everywhere.
 */
const asRunsClient = (client: { from: () => any }) =>
  client as unknown as Parameters<typeof recordIngestRun>[0];

const MINUTE = 60_000;

async function main() {
  // 1. The delay is the grace past the deadline, and it is measured from the clock passed in, not from Date.now().
  {
    const deadlineAt = 1_000_000;
    check('the delay is the grace past the deadline', runWatchdogDelayMs(deadlineAt, 10, deadlineAt - 30 * MINUTE) === 40 * MINUTE, runWatchdogDelayMs(deadlineAt, 10, deadlineAt - 30 * MINUTE));
    check('a zero grace fires at the deadline itself', runWatchdogDelayMs(deadlineAt, 0, deadlineAt - MINUTE) === MINUTE, runWatchdogDelayMs(deadlineAt, 0, deadlineAt - MINUTE));
    check('a watchdog moment already gone fires at once rather than never', runWatchdogDelayMs(deadlineAt, 10, deadlineAt + 15 * MINUTE) === 0, runWatchdogDelayMs(deadlineAt, 10, deadlineAt + 15 * MINUTE));
    check('a run five minutes past the deadline still waits out the rest of its grace', runWatchdogDelayMs(deadlineAt, 10, deadlineAt + 5 * MINUTE) === 5 * MINUTE, runWatchdogDelayMs(deadlineAt, 10, deadlineAt + 5 * MINUTE));
    check('and a watchdog moment long gone is still zero, not negative', runWatchdogDelayMs(deadlineAt, 10, deadlineAt + 60 * MINUTE) === 0, runWatchdogDelayMs(deadlineAt, 10, deadlineAt + 60 * MINUTE));
  }

  // 2. The note says which source was in flight, because the deadline cannot interrupt one that has started.
  {
    const note = runWatchdogNote({ graceMinutes: 10, deadlineMinutes: 100, lastSourceId: 'greenhouse:acme' });
    check('the note names the source in flight', note.includes('greenhouse:acme'), note);
    check('and says where the watchdog sits relative to the deadline', note.includes('10 min after the 100-minute source deadline'), note);
    const none = runWatchdogNote({ graceMinutes: 10, deadlineMinutes: 100, lastSourceId: null });
    check('a run that hung before starting a source says so', none.includes('none started'), none);
  }

  // 3. The completion values: an override wins, a summary value survives, and neither is written back to the summary.
  {
    const summary: { completedAt?: string; durationSeconds?: number } = {};
    const fromWatchdog = runRecordCompletion(summary, { completedAt: 'W', durationSeconds: 6000 }, () => 9999, () => 'NOW');
    check('the watchdog instant wins over the elapsed clock', fromWatchdog.completedAt === 'W' && fromWatchdog.durationSeconds === 6000, fromWatchdog);
    check('and the live summary is left untouched', summary.completedAt === undefined && summary.durationSeconds === undefined, summary);

    const thrown: { completedAt?: string; durationSeconds?: number } = { completedAt: 'EARLIER', durationSeconds: 12 };
    const fromFatal = runRecordCompletion(thrown, undefined, () => 9999, () => 'NOW');
    check('the fatal path keeps the time the run already recorded', fromFatal.completedAt === 'EARLIER' && fromFatal.durationSeconds === 12, fromFatal);

    const fresh: { completedAt?: string; durationSeconds?: number } = {};
    const fromNow = runRecordCompletion(fresh, undefined, () => 42, () => 'NOW');
    check('a run with nothing recorded takes now and its elapsed time', fromNow.completedAt === 'NOW' && fromNow.durationSeconds === 42, fromNow);
  }

  // 4. The row the watchdog leaves: failed, with the reason in `error` beside any degraded note.
  {
    __setIngestRunsCapabilityForTests(true);
    const note = runWatchdogNote({ graceMinutes: 10, deadlineMinutes: 100, lastSourceId: 'greenhouse:acme' });
    const { client, captured } = captureClient();
    const summary: any = {
      startedAt: '2026-12-21T20:00:00.000Z',
      sources: [],
      totalFetched: 0, totalInserted: 0, totalUpdated: 0, totalSkipped: 0, totalFailed: 0,
      cleanup: { markedExpired: 0, permanentlyDeleted: 0 },
    };
    // The stub stands in for exactly the surface recordIngestRun uses - one from(), one update(), one insert() - and
    // the cast names that contract instead of widening the stub to `any`: a stub typed loosely enough to accept
    // anything stops being evidence about the shape the real code calls.
    const wrote = await recordIngestRun(asRunsClient(client), { ...summary, completedAt: '2026-12-21T21:50:00.000Z', durationSeconds: 6600 }, {
      isDryRun: false, isShardedRun: true, isScheduledRun: true, forcedStatus: 'failed', errorNote: note,
    });
    const row = captured.updated ?? captured.inserted;
    check('the watchdog row is written', wrote === true && Boolean(row), { wrote, row: Boolean(row) });
    check('and says failed', row?.status === 'failed', row?.status);
    check('and carries the reason in error', typeof row?.error === 'string' && row.error.includes('run watchdog: no completion'), row?.error);
    check('and names the source in flight there too', row?.error?.includes('greenhouse:acme'), row?.error);
    check('and records the watchdog instant as finished_at', row?.finished_at === '2026-12-21T21:50:00.000Z' && row?.duration_seconds === 6600, { finished_at: row?.finished_at, duration_seconds: row?.duration_seconds });
  }

  // 5. A degraded note and the watchdog note both survive: one must not overwrite the other.
  {
    const { client, captured } = captureClient();
    const summary: any = {
      startedAt: '2026-12-21T20:00:00.000Z',
      sources: [],
      totalFetched: 0, totalInserted: 0, totalUpdated: 0, totalSkipped: 0, totalFailed: 0,
      cleanup: { markedExpired: 0, permanentlyDeleted: 0 },
    };
    await recordIngestRun(asRunsClient(client), { ...summary, completedAt: '2026-12-21T21:50:00.000Z', durationSeconds: 6600 }, {
      isDryRun: false, isShardedRun: true, isScheduledRun: true, forcedStatus: 'failed',
      errorNote: runWatchdogNote({ graceMinutes: 10, deadlineMinutes: 100, lastSourceId: null }),
    });
    const row = captured.updated ?? captured.inserted;
    check('the watchdog note is on the row beside the run summary', typeof row?.error === 'string' && row.error.includes('run watchdog'), row?.error);
    check('and the error column stays inside its 500-character bound', (row?.error?.length ?? 0) <= 500, row?.error?.length);
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => { console.error(err); process.exit(1); });
