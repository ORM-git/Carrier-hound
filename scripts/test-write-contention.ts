/**
 * A lock timeout is contention on our own table, not evidence about a source's data (21 Dec).
 *
 * Shard 3 on 20 Dec failed on the write-error budget with 364 job write errors and every one of them "canceling
 * statement due to lock timeout". The classifier that draws this line has been in ingest.ts all along
 * (`isLockTimeout`), and it was consulted for the retry decision and never for the counting decision - so a contended
 * row cost the same as a bad row, and a shard could fail for a reason that says nothing about the source.
 *
 * The fake below is the same shape the fetch-instant guard uses: it applies the filters production actually sends, so
 * a row is only written when the real predicate lets it through.
 *
 * Run: npx tsx scripts/test-write-contention.ts
 */
import { reportSourceRow, retryContendedUpdates, runRecordSummary, updateExistingJobs, writeIngestReport } from './ingest';
import { jobsWrite, jobsWriteGate, jobsWriteScope, resetJobsWriteGate } from './utils/jobsWriteGate';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) { passed++; console.log(`PASS ${name}`); }
  else { failed++; console.error(`FAIL ${name}${detail === undefined ? '' : ` -> ${JSON.stringify(detail)}`}`); }
}

const LOCK_TIMEOUT = { code: '55P03', message: 'canceling statement due to lock timeout' };
const REAL_ERROR = { code: '23514', message: 'new row violates check constraint "jobs_title_check"' };

/** A jobs table whose UPDATE honours .eq('id') and .lt('last_seen_at', ...), with scripted errors per id. */
function fakeClient(rows: Array<{ id: string; last_seen_at: string; title: string }>, errors: Record<string, Array<any>>) {
  const writes: string[] = [];
  const client = {
    from: (_table: string) => ({
      update: (payload: Record<string, unknown>) => {
        const filters: Array<{ op: 'eq' | 'lt'; col: string; val: unknown }> = [];
        const apply = () => {
          const id = String(filters.find((f) => f.op === 'eq' && f.col === 'id')?.val ?? '');
          const scripted = errors[id];
          if (scripted && scripted.length > 0) return { data: null, error: scripted.shift() };
          const targets = rows.filter((row) =>
            filters.every((f) => (f.op === 'eq' ? String((row as any)[f.col]) === String(f.val) : String((row as any)[f.col] ?? '') < String(f.val)))
          );
          for (const row of targets) { Object.assign(row, payload); writes.push(row.id); }
          return { data: targets.map((r) => ({ id: r.id })), error: null };
        };
        const chain: any = {
          eq: (col: string, val: unknown) => { filters.push({ op: 'eq', col, val }); return chain; },
          lt: (col: string, val: unknown) => { filters.push({ op: 'lt', col, val }); return chain; },
          select: async () => apply(),
          then: (resolve: (v: any) => any) => resolve(apply()),
        };
        return chain;
      },
    }),
  };
  return { client, writes };
}

const stats = (): any => ({ sourceName: 'fixture', sourceId: 'fixture', inserted: 0, updated: 0, failed: 0, skipped: 0 });
const row = (id: string, title = 'Old') => ({ id, last_seen_at: '2026-12-01T00:00:00.000Z', title });
const payload = (title: string) => ({ source: 'greenhouse', source_job_id: 'gh-1', title, posted_at: '2026-12-20T00:00:00.000Z' });
const FETCHED = '2026-12-20T20:00:00.000Z';

async function main() {
  // 1. A lock timeout that clears on the retry inside updateExistingJobs is not counted at all.
  {
    const rows = [row('job-1')];
    const { client, writes } = fakeClient(rows, { 'job-1': [{ ...LOCK_TIMEOUT }] });
    const s = stats();
    await updateExistingJobs(client, [{ id: 'job-1', item: payload('New'), original: {} as any }], s, false, 0, 5, FETCHED);
    check('a lock timeout that clears on the retry writes the row', writes.length === 1 && rows[0].title === 'New', { writes, rows });
    check('and is counted as neither failed nor contended', s.failed === 0 && (s.contended ?? 0) === 0, s);
  }

  // 2. A lock timeout on both attempts is contended, NOT failed, and is queued for the end of the shard.
  {
    const rows = [row('job-2')];
    const { client, writes } = fakeClient(rows, { 'job-2': [{ ...LOCK_TIMEOUT }, { ...LOCK_TIMEOUT }] });
    const s = stats();
    await updateExistingJobs(client, [{ id: 'job-2', item: payload('New'), original: {} as any }], s, false, 0, 5, FETCHED);
    check('a contended row is not written on the first pass', writes.length === 0, writes);
    check('a contended row does not touch the write-error budget', s.failed === 0 && (s.failedStatements ?? 0) === 0, s);
    check('a contended row is counted as contended', s.contended === 1, s);
    check('and is queued for the end-of-shard retry', (s.contendedRows ?? []).length === 1, s.contendedRows);
  }

  // 3. The end-of-shard retry writes it.
  {
    const rows = [row('job-3')];
    const { client, writes } = fakeClient(rows, { 'job-3': [{ ...LOCK_TIMEOUT }, { ...LOCK_TIMEOUT }] });
    const s = stats();
    await updateExistingJobs(client, [{ id: 'job-3', item: payload('New'), original: {} as any }], s, false, 0, 5, FETCHED);
    const summary: any = { sources: [s] };
    await retryContendedUpdates(client, summary, { hasJobDescriptionsTable: false });
    check('the retry pass writes the contended row', writes.length === 1 && rows[0].title === 'New', { writes, rows });
    check('the retry pass counts it as an update, not a failure', s.updated === 1 && s.failed === 0, s);
    check('and the queue is emptied', (s.contendedRows ?? []).length === 0, s.contendedRows);
  }

  // 4. A contended row that fails for a REAL reason on the retry is a genuine failure. The split must not hide errors.
  {
    const rows = [row('job-4')];
    const { client } = fakeClient(rows, { 'job-4': [{ ...LOCK_TIMEOUT }, { ...LOCK_TIMEOUT }, { ...REAL_ERROR }, { ...REAL_ERROR }] });
    const s = stats();
    await updateExistingJobs(client, [{ id: 'job-4', item: payload('New'), original: {} as any }], s, false, 0, 5, FETCHED);
    await retryContendedUpdates(client, { sources: [s] } as any, { hasJobDescriptionsTable: false });
    check('a real failure on the retry pass lands in failed', s.failed === 1, s);
    check('and in failedStatements, which the budget is judged on', (s.failedStatements ?? 0) === 1, s);
  }

  // 5. A row still contended on the retry pass is left, not re-queued.
  {
    const rows = [row('job-5')];
    const { client } = fakeClient(rows, { 'job-5': [{ ...LOCK_TIMEOUT }, { ...LOCK_TIMEOUT }, { ...LOCK_TIMEOUT }, { ...LOCK_TIMEOUT }] });
    const s = stats();
    await updateExistingJobs(client, [{ id: 'job-5', item: payload('New'), original: {} as any }], s, false, 0, 5, FETCHED);
    await retryContendedUpdates(client, { sources: [s] } as any, { hasJobDescriptionsTable: false });
    check('a row still contended after the retry is not re-queued', (s.contendedRows ?? []).length === 0, s.contendedRows);
    check('and is still not counted as a failure', s.failed === 0, s);
    check('and is not counted twice in contended', s.contended === 1 && s.stillContended === 1, s);
  }

  // 6. The retry keeps the original fetch instant. Using the retry's own clock would overwrite a row another writer
  // refreshed after we fetched, which is the one thing the .lt('last_seen_at') guard is there to prevent.
  {
    const rows = [row('job-7')];
    rows[0].last_seen_at = '2026-12-20T21:00:00.000Z'; // newer than FETCHED, older than the retry's wall clock
    const { client, writes } = fakeClient(rows, { 'job-7': [{ ...LOCK_TIMEOUT }, { ...LOCK_TIMEOUT }] });
    const s = stats();
    await updateExistingJobs(client, [{ id: 'job-7', item: payload('New'), original: {} as any }], s, false, 0, 5, FETCHED);
    check('the row is queued with the fetch instant it was read at', s.contendedRows?.[0]?.item?.__seenAt === FETCHED, s.contendedRows?.[0]?.item?.__seenAt);
    await retryContendedUpdates(client, { sources: [s] } as any, { hasJobDescriptionsTable: false });
    check('and the retry does not overwrite a row refreshed after that instant', writes.length === 0, writes);
  }

  // 7. A genuine error is never counted as contention.
  {
    const rows = [row('job-6')];
    const { client } = fakeClient(rows, { 'job-6': [{ ...REAL_ERROR }, { ...REAL_ERROR }] });
    const s = stats();
    await updateExistingJobs(client, [{ id: 'job-6', item: payload('New'), original: {} as any }], s, false, 0, 5, FETCHED);
    check('a real write error is failed, never contended', s.failed === 1 && (s.contended ?? 0) === 0, s);
  }

  // 8. The count reaches the record, not only the job log. #3145 moved a lock timeout out of `errors`, so a shard that
  // hit a lock storm reads exactly like a clean one unless the number is carried into the artifact and the run row.
  {
    const s: any = { ...stats(), fetched: 10, failed: 0, contended: 3, stillContended: 1 };
    const reported = reportSourceRow(s);
    check('the per-source report row carries contended', reported.contended === 3, reported);
    check('and still_contended', reported.still_contended === 1, reported);
    check('and still reports no errors, because contention is not one', reported.errors === 0, reported);
  }

  // 9. The run row sums it across sources and changes no verdict: a contended row must not become a warning or a
  // failure here, or the gate would start failing cycles on our own concurrency again by another route.
  {
    const quiet: any = { ...stats(), sourceName: 'quiet', fetched: 4, failed: 0 };
    const hit: any = { ...stats(), sourceName: 'hit', fetched: 9, failed: 0, contended: 5, stillContended: 2 };
    const summary = runRecordSummary({ sources: [quiet, hit], totalFailed: 0, totalWarnings: 0, writeErrorBudgetExceeded: false } as any);
    check('the run summary carries contended summed across sources', summary.contended === 5, summary);
    check('and still_contended', summary.still_contended === 2, summary);
    check('and contention adds no warning', summary.warnings === 0 && summary.warning_reasons.length === 0, summary);
    check('and no failure', summary.failed === 0, summary);
  }

  // 10. The artifact carries it in both halves: the JSON totals and the markdown line a reader actually opens.
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ingest-report-'));
    const hit: any = { ...stats(), sourceName: 'hit', fetched: 9, failed: 0, contended: 5, stillContended: 2 };
    const clean: any = { ...stats(), sourceName: 'clean', fetched: 3, failed: 0 };
    const summary: any = {
      startedAt: FETCHED, completedAt: FETCHED, durationSeconds: 1, dryRun: true,
      totalFetched: 12, totalInserted: 0, totalUpdated: 0, totalUnchanged: 0, totalSkipped: 0,
      totalDuplicateSkipped: 0, totalWarnings: 0, totalFailed: 0, totalBlocked: 0,
      sources: [clean, hit],
    };
    const progress: any = {
      shard_id: 3, slice_size: 2, next_index: 2, order: 'config', sources_attempted: 2, sources_with_rows: 2,
      sources_left: 0, jobs_fetched: 12, jobs_written: 0, stopped_by: null, complete: true,
    };
    const jsonPath = writeIngestReport(summary, progress, dir);
    const artifact = JSON.parse(fs.readFileSync(jsonPath as string, 'utf8'));
    check('the artifact totals carry contended', artifact.totals.contended === 5, artifact.totals);
    check('and still_contended', artifact.totals.still_contended === 2, artifact.totals);
    check('and errors stays 0', artifact.totals.errors === 0, artifact.totals);
    const md = fs.readFileSync(path.join(dir, 'reports', 'ingest-report.md'), 'utf8');
    check('the markdown names the contention count', md.includes('write contention: 5 row(s)') && md.includes('2 still contended and left'), md.split('\n').slice(0, 12).join('\n'));
    check('and names the source that was contended', md.includes('| hit |') && md.includes('| clean |'), 'sections');
    check('and only the contended source is in the contention table', md.includes("## Write contention") && !md.includes('| clean | fixture |'), 'contention section');
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // What the gate costs one source (29 Dec 2026). `write_ms` says how long a source's writes took, not how much of the
  // single writer it consumed, and a process-global counter cannot answer that while two workers share the gate: their
  // statements land in the same number. The store is per async context, so this is the cell that says the split is per
  // source and not per process - the reading that decides whether the gate or the shard count is the ingest ceiling.
  {
    resetJobsWriteGate();
    const a = { statements: 0, waitMs: 0 };
    const b = { statements: 0, waitMs: 0 };
    const work = (scope: { statements: number; waitMs: number }) =>
      jobsWriteScope.run(scope, async () => {
        for (let i = 0; i < 2; i++) {
          await jobsWrite(async () => {
            await new Promise((resolve) => setTimeout(resolve, 5));
            return 'ok';
          });
        }
      });
    await Promise.all([work(a), work(b)]);
    check(
      'each source is charged its own statements, not the process total',
      a.statements === 2 && b.statements === 2 && jobsWriteGate.statements === 4,
      { a: a.statements, b: b.statements, total: jobsWriteGate.statements }
    );
    check(
      'and the source that queued is charged the wait',
      a.waitMs + b.waitMs > 0 && jobsWriteGate.maxInFlight === 1,
      { a: a.waitMs, b: b.waitMs, maxInFlight: jobsWriteGate.maxInFlight }
    );

    const ingestSource = fs.readFileSync(
      path.join(path.dirname(new URL(import.meta.url).pathname), 'ingest.ts'),
      'utf8'
    );
    check(
      'the source summary carries the gate count',
      /gate_stmts=\$\{gateScope\.statements\}/.test(ingestSource)
    );
    check(
      'and the scope is opened per source, not per process',
      /const gateScope: \{ statements: number; waitMs: number \} = \{ statements: 0, waitMs: 0 \};\s*jobsWriteScope\.enterWith\(gateScope\);/.test(ingestSource)
    );
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => { console.error(err); process.exit(1); });
