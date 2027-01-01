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
 *  - UNLESS that run was cut by the deadline rather than finishing its cycle. A truncated run left work undone, so
 *    the fire queued behind it has something to do and is admitted - once. A truncated run that was itself admitted
 *    behind its predecessor does not admit another: the admission must not become a back-to-back chain, which is the
 *    pressure the recency window exists to prevent.
 *
 * The concurrency block is not part of this. ingest.yml already says cancel-in-progress: false on the group
 * ingest-pipeline, and a scheduled fire that arrives during a run is created and waits in pending. Run 52437097699
 * on 29 Dec was exactly that: created for the 04:17Z cron, held by the group while a dispatch ran, and started at
 * 04:42:29Z - 25 minutes and 29 seconds late, with github_run_id 52437097699 and no manual dispatch behind it. It
 * was not dropped. It was late.
 *
 * A late fire is worse than a missing one. It starts the moment its predecessor ends, finds a successful run that
 * finished zero minutes ago inside the recency window, and is skipped - so it consumes a run, reports green and
 * ingests nothing. That is the case this change admits, once, and only when the predecessor was cut by its deadline.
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

/**
 * A fire admitted behind a deadline-cut run starts within minutes of that run ending, because that is what the
 * queue does. A scheduled fire starts on its own clock, well after the previous run ended. So the gap between a
 * run's start and its predecessor's end is how an admitted fire is told apart from a scheduled one - and how a
 * second consecutive admission is refused without needing a marker written anywhere.
 */
export const CHAIN_GUARD_MINUTES = 15;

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
 * @param {number} [input.recent_minutes]    window in which a finished successful run means "duplicate fire",
 *                                            measured from either its start or its end - see the filter below
 * @param {number} [input.stale_minutes]     age past which a heartbeat-less run is stuck
 * @param {number} [input.heartbeat_fresh_minutes]
 * @param {Array}  [input.in_progress]       [{ id, started_at, ingest_jobs, heartbeat_at }]
 * @param {number} [input.chain_guard_minutes] minutes after a predecessor's end within which a run counts as queued
 * @param {Array}  [input.completed]         [{ id, started_at, ended_at, ingest_jobs_succeeded, truncated }]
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
  const chainMinutes = Number.isFinite(data.chain_guard_minutes)
    ? data.chain_guard_minutes
    : CHAIN_GUARD_MINUTES;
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

  const completedRuns = (Array.isArray(data.completed) ? data.completed : [])
    .filter((run) => run && run.id != null && String(run.id) !== selfId)
    // A run whose own guard skipped the ingest jobs is green but did no work: it does not count.
    .filter((run) => Number(run.ingest_jobs_succeeded) > 0)
    .filter((run) => {
      // 1 Jan 2027: a run that ENDED inside the window counts as recent even when it started long before it. The
      // start-only test could not see the case this window exists for: #448 started 06:17:45Z, ran 107 minutes and
      // ended 08:05:13Z, and #449's guard ran at 08:05:15Z - two seconds later - and admitted the copy that had been
      // queued behind it the whole time. Two full ingests back to back is exactly the load this window removes.
      const startedAge = minutesSince(nowMs, run.started_at);
      const endedAge = minutesSince(nowMs, run.ended_at);
      return (
        (startedAge !== null && startedAge <= recentMinutes) ||
        (endedAge !== null && endedAge <= recentMinutes)
      );
    })
    .sort((a, b) => Date.parse(b.started_at) - Date.parse(a.started_at));

  if (completedRuns.length > 0) {
    const newest = completedRuns[0];
    const id = String(newest.id);

    // Truncation is the one fact that separates "this fire is a duplicate" from "this fire has work to do".
    // It comes from the run's own record. A missing record proves nothing, so it keeps today's behaviour.
    const truncated = newest.truncated === true;

    if (!truncated) {
      const why = newest.truncated === false
        ? 'its own record says the cycle completed'
        : 'its own record does not prove the cycle was cut short';
      return {
        skip: true,
        reason: `Run ${id} finished successfully within ${recentMinutes} min and ${why}: skipping this fire.`,
        warnings,
      };
    }

    // One admission only. An admitted fire is one that started within the chain bound of its predecessor's end;
    // admitting again behind it would chain deadline-cut runs back to back for as long as the deadline keeps
    // cutting them, which is the database pressure this window exists to prevent.
    const previous = completedRuns.find(
      (run) => Date.parse(run.started_at) < Date.parse(newest.started_at)
    );
    if (previous && previous.ended_at) {
      const gap = (Date.parse(newest.started_at) - Date.parse(previous.ended_at)) / 60000;
      if (Number.isFinite(gap) && gap <= chainMinutes) {
        return {
          skip: true,
          reason:
            `Run ${id} was cut by the deadline, but it was itself admitted behind run ${previous.id} ` +
            `(started ${Math.max(0, Math.round(gap))} min after it ended): refusing a second consecutive ` +
            `admission, so a cut run cannot become a permanent back-to-back chain.`,
          warnings,
        };
      }
    }

    return {
      skip: false,
      reason:
        `Run ${id} was cut by the deadline rather than finishing its cycle, so this fire has work to do: ` +
        `admitted once, on that basis.`,
      warnings,
    };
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
