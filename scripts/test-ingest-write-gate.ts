/**
 * The jobs write gate: one writer at a time inside the ingest process.
 *
 * Why this file exists: the 09:17Z run failed with 364 write errors, all `canceling statement due to lock timeout`,
 * from ONE shard process with two workers. Nothing in the run serialised its writers, and no test could tell whether
 * that was still true. These cells drive the production helpers with an instrumented client that records how many
 * statements are in flight, so a helper that stops going through the gate reds here.
 *
 * Offline only: no database, no network.
 *
 * Run: npx tsx scripts/test-ingest-write-gate.ts
 */
import { updateExistingJobs, touchUnchangedLastSeen, upsertLegacyTypedJobs } from './ingest';
import { jobsWrite, jobsWriteGate, jobsWriteGatePolicy, resetJobsWriteGate } from './utils/jobsWriteGate';
import type { SourceStats } from './types';

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) {
    passed++;
    console.log(`PASS ${name}`);
  } else {
    failed++;
    console.error(`FAIL ${name}${detail === undefined ? '' : ` -> ${JSON.stringify(detail)}`}`);
  }
}

function stats(): SourceStats {
  return { sourceId: 's', sourceName: 'S', type: 'greenhouse', fetched: 0, normalized: 0, inserted: 0, updated: 0, skipped: 0, failed: 0 };
}

/**
 * A client whose every statement is a thenable that records concurrency. It answers the two shapes the write helpers
 * use (a chain ending in .select(), and a chain awaited directly), and nothing else - a helper that reaches for a new
 * shape should fail loudly here rather than pass by accident.
 */
function instrumentedClient(opts: { failFirst?: number } = {}) {
  const state = { inFlight: 0, max: 0, statements: 0, failedOnce: 0 };
  const statement = async () => {
    state.inFlight++;
    state.statements++;
    if (state.inFlight > state.max) state.max = state.inFlight;
    await new Promise((r) => setTimeout(r, 5));
    state.inFlight--;
    // supabase-js answers with an error object rather than throwing, so that is what the helper sees. The throw path
    // is covered directly above, where the gate is what is under test.
    if (opts.failFirst && state.failedOnce < opts.failFirst) {
      state.failedOnce++;
      return { data: null, error: { message: 'boom', code: 'XX000' } };
    }
    return { data: [{ id: 'row', source_job_id: 'j' }], error: null };
  };
  const chain: any = {
    eq: () => chain,
    lt: () => chain,
    in: () => chain,
    select: () => chain,
    then: (resolve: any, reject: any) => statement().then(resolve, reject),
  };
  const client = {
    from: () => ({ update: () => chain, insert: () => chain, upsert: () => chain, select: () => chain }),
  };
  return { client, state };
}

async function main() {
  // ---- 1. No write path can run outside the gate ------------------------------------------------------
  // Three production write paths, started together. The instrumented client counts statements actually in flight, so
  // a helper that stops taking the gate shows up as a second statement overlapping the first.
  {
    resetJobsWriteGate();
    const { client, state } = instrumentedClient();
    const updateStats = stats();
    const heartbeatStats = stats();
    await Promise.all([
      updateExistingJobs(client, [{ id: 'a', item: {}, original: {} as any }, { id: 'b', item: {}, original: {} as any }], updateStats, false, 0),
      touchUnchangedLastSeen(client, ['c', 'd', 'e'], heartbeatStats, 0, 1, 'S'),
      upsertLegacyTypedJobs(client, [{ job_type: 'full-time', posted_at: '2026-12-01', apply_url: 'u', source: 'x' } as any], { hasSourceIdColumn: false, hasVerifiedColumn: false }),
    ]);
    check('every jobs write goes through the gate: never two statements in flight', state.max === 1, state);
    check('the gate saw every statement the helpers issued', jobsWriteGate.statements === state.statements, { gate: jobsWriteGate.statements, client: state.statements });
    check('the rows landed: the update path wrote both rows', updateStats.updated === 2, updateStats);
    check('the heartbeat touched every id it was given', heartbeatStats.unchangedTouched === 3, heartbeatStats);
  }

  // ---- 2. A throw releases the gate -------------------------------------------------------------------
  {
    resetJobsWriteGate();
    let threw = false;
    try {
      await jobsWrite(async () => { throw new Error('boom'); });
    } catch {
      threw = true;
    }
    check('the throwing write rethrows to its caller', threw);
    check('in flight returns to zero after a throw', jobsWriteGate.inFlight === 0, jobsWriteGate);
    const after = await jobsWrite(async () => 'ok');
    check('a write after a throw still runs, so the gate is not wedged', after.status === 'done' && (after as any).value === 'ok', after);
  }

  // The same property through a production helper: the first statement rejects, and the next source's heartbeat
  // still runs. A gate that leaked on the exception path would leave this second call waiting forever.
  {
    resetJobsWriteGate();
    // Two failures: the update path retries once, so both attempts must fail for the row to be counted.
    const { client } = instrumentedClient({ failFirst: 2 });
    const brokenStats = stats();
    await updateExistingJobs(client, [{ id: 'a', item: {}, original: {} as any }], brokenStats, false, 0);
    const nextStats = stats();
    await touchUnchangedLastSeen(client, ['c'], nextStats, 0, 1, 'S');
    check('a rejected write does not stop the next source writing', nextStats.unchangedTouched === 1, nextStats);
    check('the rejected write was counted as a failure, the next one was not', brokenStats.failed === 1 && nextStats.failed === 0, { broken: brokenStats.failed, next: nextStats.failed });
  }

  // ---- 3. A writer that cannot get the gate defers, and says so -----------------------------------------
  {
    resetJobsWriteGate();
    let releaseHold!: () => void;
    const hold = new Promise<void>((r) => { releaseHold = r; });
    const held = jobsWrite(async () => { await hold; return 'held'; });
    await new Promise((r) => setTimeout(r, 5));
    jobsWriteGatePolicy.maxWaitMs = 15;
    const deferred = await jobsWrite(async () => 'never ran', { rows: 3 });
    check('a write that cannot get the gate is deferred instead of waiting forever', deferred.status === 'deferred', deferred);
    check('the deferral is counted, with the rows it carried', jobsWriteGate.deferredStatements === 1 && jobsWriteGate.deferredRows === 3, jobsWriteGate);
    releaseHold();
    const heldOutcome = await held;
    check('the writer that held the gate completes normally', heldOutcome.status === 'done', heldOutcome);
    const afterRelease = await jobsWrite(async () => 'ok');
    check('the queue moves on after a deferral', afterRelease.status === 'done', afterRelease);
  }

  // The same through a production helper: the rows are deferred, and deferred is NOT an error. Counting them as
  // failures is what failed the shard; counting them silently is what hid 13 blocked boards for a day.
  {
    resetJobsWriteGate();
    let releaseHold!: () => void;
    const hold = new Promise<void>((r) => { releaseHold = r; });
    const held = jobsWrite(async () => { await hold; return 'held'; });
    await new Promise((r) => setTimeout(r, 5));
    jobsWriteGatePolicy.maxWaitMs = 15;
    const { client } = instrumentedClient();
    const deferredStats = stats();
    await touchUnchangedLastSeen(client, ['c', 'd'], deferredStats, 0, 1, 'S');
    check('a helper whose statement is deferred reports the rows as deferred', deferredStats.deferredForGate === 2, deferredStats);
    check('a deferred heartbeat is not a failed write', deferredStats.failed === 0 && deferredStats.failedStatements === undefined, deferredStats);
    releaseHold();
    await held;
  }

  resetJobsWriteGate();
  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
