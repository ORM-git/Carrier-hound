/**
 * Row 47: whether a scheduled ingest fire should run, or whether another run is already working.
 *
 * This decision used to live inline in .github/workflows/ingest.yml, where no cell could be run against it,
 * which is how it kept a creation-time window for months: a run created at 10:16Z and still working at 21:44Z
 * was invisible to it, so the next fire started on top of it and two runs wrote the same boards at once.
 *
 * The rule it applies now: liveness, not age.
 *  - A run whose ingest job has not completed is WORKING while its own record's heartbeat is fresh, however
 *    long it has been going. Its age is not evidence of anything; an hours-old run that is still writing rows
 *    is exactly the case that used to slip through.
 *  - The same run with a stale heartbeat is a STUCK record: the row says running but nothing has moved. It is
 *    reported and does not block, because a record nobody updates must not stop every future fire.
 *  - A run that finished successfully inside the recency window is a duplicate fire. A green run whose own
 *    guard skipped the ingest jobs did no work and does not count.
 *
 * Usage (the workflow builds the input from the Actions API and the run's own record):
 *   node scripts/ingest-fire-guard.mjs /tmp/ingest-fire-guard-input.json
 * prints {"skip":bool,"reason":str,"warnings":[...]} on stdout.
 */
import fs from 'node:fs';

/** Minutes of silence after which a run's own heartbeat is no longer evidence that it is working. */
export const HEARTBEAT_FRESH_MINUTES = 15;

/** Age past which a run without a heartbeat is a stuck record rather than a working one. */
export const STALE_MINUTES = 180;

function minutesSince(nowMs, iso) {
  if (!iso) return null;
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return null;
  return (nowMs - t) / 60000;
}

/**
 * The decision, as a pure function.
 *
 * @param {object} input
 * @param {string} [input.run_id]            this fire's own run id, never a reason to skip itself
 * @param {string} [input.now]               ISO instant; defaults to the clock
 * @param {number} [input.recent_minutes]    window in which a finished successful run means "duplicate fire"
 * @param {number} [input.stale_minutes]     age past which a heartbeat-less run is stuck
 * @param {number} [input.heartbeat_fresh_minutes]
 * @param {Array}  [input.in_progress]       [{ id, started_at, ingest_jobs, heartbeat_at }]
 * @param {Array}  [input.completed]         [{ id, started_at, ingest_jobs_succeeded }]
 * @returns {{skip: boolean, reason: string, warnings: string[]}}
 */
export function decideFireGuard(input) {
  const data = input || {};
  const nowMs = data.now ? Date.parse(data.now) : Date.now();
  const recentMinutes = Number.isFinite(data.recent_minutes) ? data.recent_minutes : 50;
  const staleMinutes = Number.isFinite(data.stale_minutes) ? data.stale_minutes : STALE_MINUTES;
  const freshMinutes = Number.isFinite(data.heartbeat_fresh_minutes)
    ? data.heartbeat_fresh_minutes
    : HEARTBEAT_FRESH_MINUTES;
  const selfId = data.run_id == null ? null : String(data.run_id);
  const warnings = [];

  for (const run of Array.isArray(data.in_progress) ? data.in_progress : []) {
    if (!run || run.id == null) continue;
    const id = String(run.id);
    if (selfId !== null && id === selfId) continue;
    // A run whose ingest job already completed is not working, whatever the workflow run's own status says.
    if (!(Number(run.ingest_jobs) > 0)) continue;

    const age = minutesSince(nowMs, run.started_at);
    const heartbeatAge = minutesSince(nowMs, run.heartbeat_at);
    // A clock that runs slightly ahead must not make a live run look stuck.
    const heartbeatFresh = heartbeatAge !== null && heartbeatAge <= freshMinutes;
    const youngEnough = age !== null && age <= staleMinutes;

    if (heartbeatFresh || youngEnough) {
      // Name both facts whenever the heartbeat is not the reason: a young run with a stale heartbeat is more likely
      // a broken heartbeat writer than a dead run, so it blocks on age - but the reader of the log has to be able to
      // tell those two apart, and a reason that says only "inside the bound" cannot.
      const why = heartbeatFresh
        ? `its own record heartbeat is ${Math.max(0, Math.round(heartbeatAge))} min old`
        : `${Math.round(age)} min in, inside the ${staleMinutes}-minute bound, and its record heartbeat is ${heartbeatAt(heartbeatAge)} so it is not evidence either way`;
      return {
        skip: true,
        reason: `Run ${id} has ${run.ingest_jobs} ingest job(s) still working (${why}): skipping this fire.`,
        warnings,
      };
    }

    warnings.push(
      `Run ${id} is marked in progress ${age === null ? 'with no start time' : `${Math.round(age)} min in`} ` +
        `but its record heartbeat is ${heartbeatAt(heartbeatAge)}: treating it as a stuck record, not a working ` +
        `run, and not blocking this fire. Check whether it is stuck.`
    );
  }

  for (const run of Array.isArray(data.completed) ? data.completed : []) {
    if (!run || run.id == null) continue;
    const id = String(run.id);
    if (selfId !== null && id === selfId) continue;
    // A run whose own guard skipped the ingest jobs is green but did no work: it does not count.
    if (!(Number(run.ingest_jobs_succeeded) > 0)) continue;
    const age = minutesSince(nowMs, run.started_at);
    if (age !== null && age <= recentMinutes) {
      return {
        skip: true,
        reason: `Run ${id} finished successfully within ${recentMinutes} min: skipping this fire.`,
        warnings,
      };
    }
  }

  return { skip: false, reason: 'No working run and no recent successful run: this fire runs.', warnings };
}

function heartbeatAt(heartbeatAge) {
  return heartbeatAge === null ? 'absent' : `${Math.max(0, Math.round(heartbeatAge))} min old`;
}

// CLI: read the input file, print the decision. The workflow reads .skip and turns .warnings into annotations.
if (process.argv[1] && process.argv[1].endsWith('ingest-fire-guard.mjs')) {
  const path = process.argv[2];
  if (!path) {
    console.error('usage: node scripts/ingest-fire-guard.mjs <input.json>');
    process.exit(2);
  }
  const decision = decideFireGuard(JSON.parse(fs.readFileSync(path, 'utf8')));
  process.stdout.write(`${JSON.stringify(decision)}\n`);
}
