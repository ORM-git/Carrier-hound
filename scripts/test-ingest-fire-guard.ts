/**
 * Row 47: the ingest fire guard must miss neither a working run nor a stuck one.
 *
 * The defect: the guard judged a run by its age, because a run wrote only a start row and an end row. A run
 * created at 10:16Z and still writing rows at 21:44Z was invisible to it (the creation-window version) or
 * ignored by it (the 180-minute version), so the next fire started on top of it and two runs wrote the same
 * boards at once.
 *
 * The fix has two halves, and both are tested here:
 *   - the run says it is working, from inside the run (heartbeatIngestRun writes coverage.heartbeat_at into its
 *     own ingest_runs row, conditional on the row still saying running);
 *   - the guard decides on that liveness, in a script a cell can run (scripts/ingest-fire-guard.mjs).
 *
 * The heartbeat cells below are the ones that bite: delete the liveness test from decideFireGuard and the
 * six-hour-old working run stops blocking, which is exactly the overlap this row exists for.
 *
 * Run: npx tsx scripts/test-ingest-fire-guard.ts
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { decideFireGuard } from './ingest-fire-guard.mjs';
import { heartbeatIngestRun } from './ingest';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) { passed++; console.log(`PASS ${name}`); }
  else { failed++; console.error(`FAIL ${name}${detail === undefined ? '' : ` -> ${JSON.stringify(detail)}`}`); }
}

const NOW = '2026-12-20T10:00:00.000Z';
const at = (minutesAgo: number) => new Date(Date.parse(NOW) - minutesAgo * 60000).toISOString();

/** A fake ingest_runs table for one row, recording the patch the writer sends. */
function fakeIngestRuns(row: Record<string, unknown> | null, updateError: { message: string } | null = null, columns: string[] | null = null) {
  const calls = { selects: 0, updates: [] as Array<Record<string, unknown>>, filters: [] as Array<[string, string, unknown]> };
  const client = {
    from: (table: string) => {
      if (table !== 'ingest_runs') throw new Error(`unexpected table ${table}`);
      return {
        select: (_cols: string) => {
          calls.selects++;
          // A fake that accepts any column cannot fail the way production does. ingest_runs there has no `coverage`
          // column, so naming it is a 400 rather than an empty row - and that 400 is the whole reason the heartbeat
          // was never written (30 Dec 2026). `columns` makes the failure reachable from a cell.
          if (columns) {
            const named = _cols.split(',').map((c) => c.trim()).filter(Boolean);
            const missing = named.filter((c) => !columns.includes(c));
            if (missing.length > 0) {
              return {
                eq: (_col: string, _val: unknown) => ({
                  maybeSingle: async () => ({ data: null, error: { message: `column ingest_runs.${missing[0]} does not exist` } }),
                }),
              };
            }
          }
          return {
            eq: (_col: string, val: unknown) => ({
              maybeSingle: async () => ({ data: row, error: null }),
            }),
          };
        },
        update: (patch: Record<string, unknown>) => {
          const chain: any = {
            eq: (col: string, val: unknown) => {
              calls.filters.push(['eq', col, val]);
              return chain;
            },
            then: (resolve: (v: any) => any) => {
              calls.updates.push(patch);
              return resolve({ error: updateError });
            },
          };
          return chain;
        },
      };
    },
  };
  return { client: client as any, calls };
}

async function main() {
  // ---- 1. The decision, on the row's own case ------------------------------------------------
  const workingSixHours = {
    run_id: '1234',
    now: NOW,
    recent_minutes: 50,
    in_progress: [{ id: '999', started_at: at(360), ingest_jobs: 1, heartbeat_at: at(3) }],
    completed: [],
  };
  {
    const d = decideFireGuard(workingSixHours);
    check('a six-hour-old run with a fresh heartbeat blocks the fire', d.skip === true, d);
    check('and says why, naming the heartbeat', /heartbeat is 3 min old/.test(d.reason), d.reason);
  }

  // Delete the liveness test and this one goes with it: the same run is far past the age bound.
  {
    const d = decideFireGuard({
      ...workingSixHours,
      in_progress: [{ id: '999', started_at: at(360), ingest_jobs: 1, heartbeat_at: at(120) }],
    });
    check('a six-hour-old run whose heartbeat stopped does not block the fire', d.skip === false, d);
    check('and is reported as a stuck record, not silently dropped', d.warnings.some((w: string) => /stuck record/.test(w)), d.warnings);
  }
  // Young and stale: inside the age bound, heartbeat not fresh. It blocks - a young run with a stale heartbeat is
  // more likely a broken heartbeat writer than a dead run, and blocking is the safe side of that bet - but the log
  // has to say both facts, or the next reader cannot tell a broken writer from a slow run.
  {
    const d = decideFireGuard({
      ...workingSixHours,
      in_progress: [{ id: '999', started_at: at(60), ingest_jobs: 1, heartbeat_at: at(40) }],
    });
    check('a young run with a stale heartbeat blocks the fire', d.skip === true, d);
    check('and names the age bound', /inside the 180-minute bound/.test(d.reason), d.reason);
    check('and names the stale heartbeat beside it', /heartbeat is 40 min old/.test(d.reason), d.reason);
  }
  {
    const d = decideFireGuard({
      ...workingSixHours,
      in_progress: [{ id: '999', started_at: at(60), ingest_jobs: 1, heartbeat_at: null }],
    });
    check('a young run with no heartbeat at all blocks the fire', d.skip === true, d);
    check('and says the heartbeat is absent', /heartbeat is absent/.test(d.reason), d.reason);
  }
  {
    const d = decideFireGuard({
      ...workingSixHours,
      in_progress: [{ id: '999', started_at: at(360), ingest_jobs: 1, heartbeat_at: null }],
    });
    check('a run with no heartbeat at all does not block the fire', d.skip === false, d);
    check('and its warning says the heartbeat is absent', d.warnings.some((w: string) => /heartbeat is absent/.test(w)), d.warnings);
  }
  {
    const d = decideFireGuard({
      ...workingSixHours,
      in_progress: [{ id: '999', started_at: at(20), ingest_jobs: 2, heartbeat_at: null }],
    });
    check('a young run with no heartbeat yet still blocks the fire', d.skip === true, d);
  }
  {
    const d = decideFireGuard({
      ...workingSixHours,
      in_progress: [{ id: '999', started_at: at(360), ingest_jobs: 0, heartbeat_at: at(1) }],
    });
    check('a run whose ingest job already completed is not working, whatever its run status', d.skip === false, d);
  }
  {
    const d = decideFireGuard({
      ...workingSixHours,
      in_progress: [{ id: '1234', started_at: at(5), ingest_jobs: 1, heartbeat_at: at(1) }],
    });
    check('a fire never blocks itself', d.skip === false, d);
  }
  {
    // A clock that is a little ahead must not make a live run look stuck.
    const d = decideFireGuard({
      ...workingSixHours,
      in_progress: [{ id: '999', started_at: at(360), ingest_jobs: 1, heartbeat_at: at(-2) }],
    });
    check('a heartbeat stamped in the future still counts as fresh', d.skip === true, d);
  }

  // ---- 2. The recency window, unchanged -------------------------------------------------------
  {
    const d = decideFireGuard({ run_id: '1234', now: NOW, recent_minutes: 50, in_progress: [], completed: [{ id: '888', started_at: at(20), ingest_jobs_succeeded: 1 }] });
    check('a successful run inside the window blocks the fire', d.skip === true && /within 50 min/.test(d.reason), d);
  }
  {
    const d = decideFireGuard({ run_id: '1234', now: NOW, recent_minutes: 50, in_progress: [], completed: [{ id: '888', started_at: at(20), ingest_jobs_succeeded: 0 }] });
    check('a green run that did no work does not block the fire', d.skip === false, d);
  }
  {
    const d = decideFireGuard({ run_id: '1234', now: NOW, recent_minutes: 50, in_progress: [], completed: [{ id: '888', started_at: at(400), ingest_jobs_succeeded: 3 }] });
    check('a successful run outside the window does not block the fire', d.skip === false, d);
  }
  {
    const d = decideFireGuard({ run_id: '1234', now: NOW, in_progress: [], completed: [] });
    check('nothing in flight and nothing recent: the fire runs', d.skip === false && d.warnings.length === 0, d);
  }
  // ---- 2b. A run that ENDED inside the window, measured 1 Jan 2027 -----------------------------
  // The live shape, to the minute: #448 started 06:17:45Z and ended 08:05:13Z after 107 minutes, and #449's guard
  // ran at 08:05:15Z. Against a 50-minute window the start was 107 minutes old, so the start-only test admitted
  // the copy that had been queued behind it the whole time. The end was two seconds old.
  {
    const d = decideFireGuard({
      run_id: '449',
      now: NOW,
      recent_minutes: 50,
      in_progress: [],
      completed: [{ id: '448', started_at: at(107), ended_at: at(2 / 60), ingest_jobs_succeeded: 1, truncated: false }],
    });
    check(
      'a long run that ENDED inside the window blocks the fire, though it STARTED outside it',
      d.skip === true && /Run 448/.test(d.reason) && /within 50 min/.test(d.reason),
      d
    );
  }
  {
    // The short-run case must keep admitting: a run that started AND ended outside the window is not recent.
    const d = decideFireGuard({
      run_id: '1234',
      now: NOW,
      recent_minutes: 50,
      in_progress: [],
      completed: [{ id: '888', started_at: at(60), ended_at: at(55), ingest_jobs_succeeded: 1 }],
    });
    check('a run that both started and ended outside the window still does not block the fire', d.skip === false, d);
  }
  {
    // ended_at absent must not widen anything: the start still decides, exactly as before.
    const d = decideFireGuard({
      run_id: '1234',
      now: NOW,
      recent_minutes: 50,
      in_progress: [],
      completed: [{ id: '888', started_at: at(400), ingest_jobs_succeeded: 3 }],
    });
    check('a run with no end time is judged on its start, as before', d.skip === false, d);
  }

  // ---- 3. The heartbeat writer ---------------------------------------------------------------
  {
    const { client, calls } = fakeIngestRuns({
      status: 'running',
      coverage: { cycle_id: '999-1', shard_id: 3 },
      per_source_counts: { coverage: { cycle_id: '999-1', shard_id: 3 }, total: 7 },
    });
    const ok = await heartbeatIngestRun(client, 'row-1', at(2), { tableKnown: true, coverageColumn: true });
    check('a working run writes its heartbeat', ok === true && calls.updates.length === 1, { ok, calls });
    const patch: any = calls.updates[0];
    check('the heartbeat keeps the coverage it found', patch.coverage.cycle_id === '999-1' && patch.coverage.shard_id === 3, patch.coverage);
    check('the heartbeat is the instant it was given', patch.coverage.heartbeat_at === at(2), patch.coverage);
    check('per_source_counts mirrors the same coverage and keeps its other keys',
      patch.per_source_counts.total === 7 && patch.per_source_counts.coverage.heartbeat_at === at(2), patch.per_source_counts);
    check('the write is conditional on the row still saying running',
      calls.filters.some(([op, col, val]) => op === 'eq' && col === 'status' && val === 'running'), calls.filters);
  }
  {
    const { client, calls } = fakeIngestRuns({ status: 'success', coverage: { cycle_id: '999-1' }, per_source_counts: {} });
    const ok = await heartbeatIngestRun(client, 'row-1', at(2), { tableKnown: true, coverageColumn: true });
    check('a run that already finished writes no heartbeat', ok === false && calls.updates.length === 0, { ok, calls });
  }
  {
    const { client, calls } = fakeIngestRuns({ status: 'running', coverage: { cycle_id: '999-1' }, per_source_counts: {} }, { message: 'boom' });
    const ok = await heartbeatIngestRun(client, 'row-1', at(2), { tableKnown: true, coverageColumn: true });
    check('a failed heartbeat returns false and never throws', ok === false && calls.updates.length === 1, { ok, calls });
  }
  {
    const { client, calls } = fakeIngestRuns({ status: 'running', coverage: {}, per_source_counts: {} });
    const ok = await heartbeatIngestRun(client, null, at(2), { tableKnown: true, coverageColumn: true });
    check('no run row means no write', ok === false && calls.selects === 0 && calls.updates.length === 0, { ok, calls });
  }
  {
    const { client, calls } = fakeIngestRuns({ status: 'running', per_source_counts: { coverage: { cycle_id: '999-1' } } });
    const ok = await heartbeatIngestRun(client, 'row-1', at(2), { tableKnown: true, coverageColumn: false });
    check('without the coverage column the heartbeat rides in per_source_counts only',
      ok === true && !('coverage' in calls.updates[0]) && (calls.updates[0] as any).per_source_counts.coverage.heartbeat_at === at(2), calls.updates[0]);
  }
  {
    // The production shape: no `coverage` column, so the select must not name it. The old select did, got a 400,
    // and the function returned false on every call - so no run ever wrote a heartbeat and the guard's liveness
    // rule never saw one. This cell is the difference between that and a written heartbeat.
    const { client, calls } = fakeIngestRuns(
      { status: 'running', per_source_counts: { coverage: { cycle_id: '999-1' } } },
      null,
      ['status', 'per_source_counts']
    );
    const ok = await heartbeatIngestRun(client, 'row-1', at(2), { tableKnown: true, coverageColumn: false });
    check('a table without the coverage column still gets its heartbeat',
      ok === true && calls.updates.length === 1 && (calls.updates[0] as any).per_source_counts.coverage.heartbeat_at === at(2),
      { ok, calls });
  }
  {
    const { client, calls } = fakeIngestRuns({ status: 'running', coverage: {}, per_source_counts: {} });
    const ok = await heartbeatIngestRun(client, 'row-1', at(2), { tableKnown: false, coverageColumn: true });
    check('no ingest_runs table means no heartbeat, and no noise', ok === false && calls.selects === 0, { ok, calls });
  }

  // ---- 4. The wiring, so neither half can be present and uncalled ------------------------------
  {
    const ingestSrc = fs.readFileSync(path.join(__dirname, 'ingest.ts'), 'utf8');
    check('the run loop refreshes its own heartbeat',
      /await heartbeatIngestRun\(supabase, runRowId\)/.test(ingestSrc));
    check('the heartbeat is throttled to one write per interval, not one per job',
      /Date\.now\(\) - lastRunHeartbeatAt >= RUN_HEARTBEAT_INTERVAL_MS/.test(ingestSrc));
    const workflow = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'ingest.yml'), 'utf8');
    check('the fire guard calls the testable decision script', /node scripts\/ingest-fire-guard\.mjs/.test(workflow));
    check('the guard reads the run heartbeat from ingest_runs',
      /ingest_runs\?status=eq\.running/.test(workflow));
    check('the guard still reads in-progress runs from the Actions API', /status=in_progress/.test(workflow));
    check('the guard only counts ingest jobs that have not completed',
      /select\(\.status != "completed"\)/.test(workflow));
  }

  // --- a queued fire behind a deadline-cut run -------------------------------------------------------------
  //
  // The concurrency block already queues a fire that arrives during a run (ingest.yml: cancel-in-progress false,
  // group ingest-pipeline), and run 52437097699 on 29 Dec sat in pending behind a dispatch to prove it. What made
  // those queued fires vanish was this guard skipping them on a successful predecessor. These cells are the
  // admission rule: a truncated predecessor leaves work, a completed one does not, and the admission happens once.
  {
    // No run in progress: the admission rule is about a predecessor that has already finished.
    const base = { run_id: '1234', now: NOW, recent_minutes: 50, in_progress: [], completed: [] };
    const truncatedOnly = decideFireGuard({
      ...base,
      completed: [
        { id: '900', started_at: at(40), ended_at: at(5), ingest_jobs_succeeded: 1, truncated: true },
      ],
    });
    check('a fire queued behind a deadline-cut run is admitted', truncatedOnly.skip === false, truncatedOnly);
    check('and says the predecessor was cut by the deadline',
      /cut by the deadline/.test(truncatedOnly.reason), truncatedOnly.reason);
    check('and says the admission is a single one', /admitted once/.test(truncatedOnly.reason), truncatedOnly.reason);

    const completedCycle = decideFireGuard({
      ...base,
      completed: [
        { id: '900', started_at: at(40), ended_at: at(5), ingest_jobs_succeeded: 1, truncated: false },
      ],
    });
    check('a predecessor that finished its cycle still skips the fire', completedCycle.skip === true, completedCycle);
    check('and says the cycle completed', /cycle completed/.test(completedCycle.reason), completedCycle.reason);

    const unknown = decideFireGuard({
      ...base,
      completed: [{ id: '900', started_at: at(40), ended_at: at(5), ingest_jobs_succeeded: 1 }],
    });
    check('a predecessor whose record does not prove truncation skips the fire', unknown.skip === true, unknown);
    check('and says the record does not prove it',
      /does not prove the cycle was cut short/.test(unknown.reason), unknown.reason);

    const chained = decideFireGuard({
      ...base,
      completed: [
        { id: '901', started_at: at(45), ended_at: at(6), ingest_jobs_succeeded: 1, truncated: true },
        { id: '900', started_at: at(48), ended_at: at(46), ingest_jobs_succeeded: 1, truncated: true },
      ],
    });
    check('a truncated run that was itself admitted does not admit another', chained.skip === true, chained);
    check('and names the second consecutive admission',
      /second consecutive admission/.test(chained.reason), chained.reason);
    check('and names the predecessor it was admitted behind', /behind run 900/.test(chained.reason), chained.reason);

    const scheduledBehindCut = decideFireGuard({
      ...base,
      completed: [
        { id: '901', started_at: at(45), ended_at: at(6), ingest_jobs_succeeded: 1, truncated: true },
        { id: '900', started_at: at(200), ended_at: at(100), ingest_jobs_succeeded: 1, truncated: true },
      ],
    });
    check('a truncated run that started long after its predecessor is not a chain',
      scheduledBehindCut.skip === false, scheduledBehindCut);
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
