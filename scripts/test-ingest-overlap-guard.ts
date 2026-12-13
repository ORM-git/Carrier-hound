/**
 * The ingest overlap guard's decision table.
 *
 * Offline only: no database, no network. Every case is a fabricated run list, because the decision is a pure
 * function of that list - which is the whole reason the logic left the workflow's shell.
 *
 * Run: npx tsx scripts/test-ingest-overlap-guard.ts
 */
import { decideOverlap, type GuardRun } from './lib/ingest-overlap-guard';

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

const SINCE = '2026-12-13T03:00:00Z';
const SELF = 100;

const job = (name: string, status: string, conclusion: string | null) => ({ name, status, conclusion });
const run = (over: Partial<GuardRun> & { id: number }): GuardRun => ({
  status: 'completed',
  conclusion: 'success',
  created_at: '2026-12-13T03:10:00Z',
  jobs: [job('Ingest Jobs (Shard 1 of 12)', 'completed', 'success')],
  ...over,
});
const decide = (runs: GuardRun[]) => decideOverlap(runs, { runId: SELF, sinceIso: SINCE });

// ---- ACTIVE: a job executing right now, whatever its age -------------------------------------------
const writing = decide([
  run({ id: 1, status: 'in_progress', conclusion: null, created_at: '2026-12-13T01:00:00Z',
    jobs: [job('Ingest Jobs (Shard 4 of 12)', 'in_progress', null)] }),
]);
check('an uncompleted run with an ingest job in progress skips the fire, whatever its age', writing.skip, writing);
check('and the reason names the run and the timeout that bounds the wait',
  writing.reason.includes('run 1') && writing.reason.includes('120-minute'), writing.reason);

// A hung job older than its own timeout still skips: the cap is what makes that safe.
const hung = decide([
  run({ id: 2, status: 'in_progress', conclusion: null, created_at: '2026-12-13T00:00:00Z',
    jobs: [job('Ingest Jobs (Shard 9 of 12)', 'in_progress', null)] }),
]);
check('a hung in-progress job older than the window still skips rather than being ignored', hung.skip, hung);

// ---- The case the old creation-time guard got wrong ------------------------------------------------
const queuedNoJob = decide([
  run({ id: 3, status: 'queued', conclusion: null, created_at: '2026-12-13T02:00:00Z',
    jobs: [job('Ingest Jobs (Shard 7 of 12)', 'queued', null)] }),
]);
check('a merely queued run does not block the fire: it is not writing', !queuedNoJob.skip, queuedNoJob);

// ---- RECENT: finished ingest work inside the window -------------------------------------------------
const recent = decide([run({ id: 4, created_at: '2026-12-13T03:05:00Z' })]);
check('a run that finished its ingest jobs inside the window skips the fire', recent.skip, recent);
check('and the reason says it finished inside the window', recent.reason.includes('inside the window'), recent.reason);

const old = decide([run({ id: 5, created_at: '2026-12-13T01:00:00Z' })]);
check('a run that finished before the window does not skip it', !old.skip, old);

// ---- A green run whose own guard skipped the ingest jobs did no work ---------------------------------
const guardOnly = decide([
  run({ id: 6, created_at: '2026-12-13T03:05:00Z',
    jobs: [job('Skip if a recent run exists', 'completed', 'success'), job('Ingest Jobs (Shard 2 of 12)', 'completed', 'skipped')] }),
]);
check('a green run whose ingest job was skipped did no work and does not count', !guardOnly.skip, guardOnly);

// ---- Neither question fires ------------------------------------------------------------------------
const nothing = decide([]);
check('an empty run list does not skip', !nothing.skip && nothing.reason.includes('no run'), nothing);

// ---- This run never blocks itself -------------------------------------------------------------------
const selfOnly = decide([run({ id: SELF, status: 'in_progress', conclusion: null,
  jobs: [job('Ingest Jobs (Shard 3 of 12)', 'in_progress', null)] })]);
check('this run is never its own blocker', !selfOnly.skip, selfOnly);

// ---- Ordering: ACTIVE is answered before RECENT -----------------------------------------------------
const both = decide([
  run({ id: 7, created_at: '2026-12-13T03:05:00Z' }),
  run({ id: 8, status: 'in_progress', conclusion: null, created_at: '2026-12-13T02:00:00Z',
    jobs: [job('Ingest Jobs (Shard 5 of 12)', 'in_progress', null)] }),
]);
check('when both questions fire, the decision reports the one that is writing', both.skip && both.reason.includes('run 8'), both.reason);

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
