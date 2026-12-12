/**
 * Change detection in the TS ingest write path: the check that a row whose content already matches
 * is heartbeated instead of rewritten.
 *
 * Offline only: no DB, no network. The fake client models the payload semantics of public.jobs
 * (UPDATE writes only the columns sent) and records every write, so the assertions are about which
 * writes the code issues, not about a database's behaviour.
 *
 * Run: npx tsx scripts/test-ingest-change-detection.ts
 */
import {
  planExistingWrites,
  touchUnchangedLastSeen,
  updateExistingJobs,
  buildJobUpdatePayload,
} from './ingest';
import { comparableJobColumns, diffJobFields, isUnstatedPayloadValue } from './utils/jobContentFingerprint';
import { findExistingJobs } from './utils/canonicalJobWrite';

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

const stats = (): any => ({ sourceName: 'fixture', inserted: 0, updated: 0, failed: 0, skipped: 0 });

interface WriteLog {
  rowUpdates: Array<{ id: string; payload: Record<string, unknown> }>;
  batchedTouches: Array<{ ids: string[]; payload: Record<string, unknown> }>;
  descriptionUpserts: number;
}

function fakeClient(rows: Array<Record<string, unknown>>, opts: { touchFails?: boolean } = {}) {
  const log: WriteLog = { rowUpdates: [], batchedTouches: [], descriptionUpserts: 0 };
  const client = {
    from(table: string) {
      if (table === 'job_descriptions') {
        return {
          upsert: async () => {
            log.descriptionUpserts++;
            return { error: null };
          },
        };
      }
      return {
        select: (_cols: string) => ({
          eq: (col: string, val: unknown) => ({
            in: async (_key: string, ids: string[]) => ({
              data: rows.filter((r) => r[col] === val && ids.includes(String(r.source_job_id))),
              error: null,
            }),
          }),
        }),
        update: (payload: Record<string, unknown>) => ({
          eq: async (_col: string, id: string) => {
            log.rowUpdates.push({ id, payload });
            return { error: null };
          },
          in: async (_col: string, ids: string[]) => {
            log.batchedTouches.push({ ids, payload });
            return { error: opts.touchFails ? { message: 'statement timeout' } : null };
          },
        }),
      };
    },
  };
  return { client, log };
}

/** The stored row: what Postgres hands back, in Postgres's own representation. */
function storedRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'job-1',
    source: 'greenhouse',
    source_id: 'greenhouse:acme',
    source_job_id: 'gh-1',
    title: 'Engineer',
    company: 'Acme',
    location: 'Remote',
    country: 'United States',
    country_code: 'US',
    remote: true,
    is_remote: true,
    remote_scope: 'remote',
    remote_eligibility: 'unknown',
    job_type: 'full-time',
    category: 'engineering',
    role_category: 'backend',
    apply_url: 'https://acme.test/1',
    source_url: 'https://acme.test/1',
    salary_text: null,
    salary_min: '120000.00',
    salary_max: null,
    currency: 'USD',
    salary_period: null,
    posted_at: '2026-10-26T02:42:49+00:00',
    seniority: 'unknown',
    source_type: 'ats',
    verified: false,
    skills: ['b', 'a'],
    top_keywords: ['typescript'],
    dedupe_hash: 'hash-1',
    source_priority: 1,
    status: 'active',
    is_active: true,
    ...overrides,
  };
}

/** The payload the builder produces for the same content, in the source's own representation. */
function payloadRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    source: 'greenhouse',
    source_id: 'greenhouse:acme',
    source_job_id: 'gh-1',
    title: 'Engineer',
    company: 'Acme',
    location: 'Remote',
    country: 'United States',
    country_code: 'US',
    remote: true,
    is_remote: true,
    remote_scope: 'remote',
    // A source that states no eligibility: null, while the stored column carries its default.
    remote_eligibility: null,
    job_type: 'full-time',
    category: 'engineering',
    role_category: 'backend',
    apply_url: 'https://acme.test/1',
    source_url: 'https://acme.test/1',
    salary_text: null,
    salary_min: 120000,
    salary_max: null,
    currency: 'USD',
    salary_period: null,
    // Same instant, different offset: the source states its own, Postgres stores UTC.
    posted_at: '2026-10-26T02:42:49.000Z',
    seniority: 'unknown',
    source_type: 'ats',
    verified: false,
    skills: ['a', 'b'],
    top_keywords: ['typescript'],
    dedupe_hash: 'hash-1',
    source_priority: 1,
    discovered_at: '2026-11-01T00:00:00.000Z',
    last_seen_at: '2026-11-01T00:00:00.000Z',
    is_active: true,
    status: 'active',
    ...overrides,
  };
}

async function main() {
  const compareColumns = comparableJobColumns(Object.keys(payloadRow()));

  // ---- 1. Value normalisation: equal content compares equal across representations -------------
  // The comparison runs over the columns the update would actually write: an unstated null on a
  // defaulted column is dropped first, exactly as planExistingWrites does it.
  const comparedOf = (payload: Record<string, unknown>) =>
    compareColumns.filter((col) => col in payload && !isUnstatedPayloadValue(col, payload[col]));
  const identicalDiff = diffJobFields(storedRow(), buildJobUpdatePayload(payloadRow()), comparedOf(buildJobUpdatePayload(payloadRow())));
  check('identical content in the two representations compares equal (numeric text vs number, offset vs UTC, array order)',
    identicalDiff.length === 0, identicalDiff);
  check('timestamp compares as an instant, not as a string',
    diffJobFields({ posted_at: '2026-10-26T02:42:49+00:00' }, { posted_at: '2026-10-26T02:42:49.000Z' }, ['posted_at']).length === 0);
  check('array order is not a change', diffJobFields({ skills: ['b', 'a'] }, { skills: ['a', 'b'] }, ['skills']).length === 0);
  check('a different array member is a change', diffJobFields({ skills: ['b'] }, { skills: ['a'] }, ['skills']).length === 1);
  check('null and empty string are the same absence', diffJobFields({ country_code: null }, { country_code: '' }, ['country_code']).length === 0);
  check('a real value change is still reported', diffJobFields(storedRow(), { title: 'Engineer II' }, ['title']).length === 1);

  // ---- 2. The #1862 shape: a null on a defaulted column is unstated, not a change --------------
  check('unstated value on a defaulted column is not compared', isUnstatedPayloadValue('remote_eligibility', null));
  check('stated value on a defaulted column is compared', !isUnstatedPayloadValue('remote_eligibility', 'worldwide'));
  check('a non-defaulted column with a null IS compared', !isUnstatedPayloadValue('salary_text', null));
  check('null eligibility vs stored default is unchanged',
    diffJobFields({ remote_eligibility: 'unknown' }, { remote_eligibility: null }, []).length === 0);
  const defaultedColumns = compareColumns.filter((c) => !isUnstatedPayloadValue(c, payloadRow()[c]));
  check('remote_eligibility and salary_period drop out of the comparison when unstated',
    !defaultedColumns.includes('remote_eligibility') && !defaultedColumns.includes('salary_period'),
    defaultedColumns);

  // ---- 3. posted_at is compared only when the update would write it ----------------------------
  const undatedUpdate = buildJobUpdatePayload(payloadRow({ posted_at: null }));
  check('an unknown source date is not in the update payload', !('posted_at' in undatedUpdate));
  check('an unknown source date therefore cannot make a row look changed',
    !compareColumns.filter((c) => c in undatedUpdate).includes('posted_at'));

  // ---- 4. planExistingWrites: unchanged vs update vs insert -----------------------------------
  const rows = [storedRow()];
  const { client, log } = fakeClient(rows);
  const existing = await findExistingJobs(client, [payloadRow() as any], { canonical: true, compareColumns });
  check('the identity lookup carries the compared columns', Boolean(existing[0]?.row?.title), existing[0]);

  const unchangedPlan = planExistingWrites([payloadRow()], [payloadRow() as any], existing, compareColumns);
  check('an identical row plans no content write', unchangedPlan.toUpdate.length === 0 && unchangedPlan.unchanged.length === 1, unchangedPlan.toUpdate);

  const changedPlan = planExistingWrites([payloadRow({ title: 'Engineer II' })], [payloadRow({ title: 'Engineer II' }) as any], existing, compareColumns);
  check('a changed row plans an update naming the field', changedPlan.toUpdate.length === 1 && changedPlan.toUpdate[0].changedColumns?.join() === 'title', changedPlan.toUpdate[0]);

  const insertPlan = planExistingWrites([payloadRow()], [payloadRow() as any], [undefined], compareColumns);
  check('an unseen row is still an insert', insertPlan.toInsert.length === 1 && insertPlan.toUpdate.length === 0);

  const inactivePlan = planExistingWrites([payloadRow()], [payloadRow() as any],
    await findExistingJobs(fakeClient([storedRow({ is_active: false, status: 'expired' })]).client, [payloadRow() as any], { canonical: true, compareColumns }),
    compareColumns);
  check('an expired but still-listed row is reactivated, not skipped',
    inactivePlan.unchanged.length === 0 && inactivePlan.toUpdate[0]?.changedColumns?.join() === 'not-live',
    inactivePlan.toUpdate[0]);

  // ---- 5. What the write path actually issues -------------------------------------------------
  // The behaviour on main before this change: every existing hit became a full-row update, so an
  // unchanged row cost one UPDATE plus one job_descriptions upsert per run.
  const oldShapeUpdates = existing.filter(Boolean).length;
  check('the pre-fix shape would have written the unchanged row', oldShapeUpdates === 1);

  const unchangedWrites = fakeClient(rows);
  await updateExistingJobs(unchangedWrites.client, unchangedPlan.toUpdate, stats(), true, 0);
  check('no full-row update is issued for an unchanged row', unchangedWrites.log.rowUpdates.length === 0, unchangedWrites.log.rowUpdates);
  check('no job_descriptions upsert is issued for an unchanged row', unchangedWrites.log.descriptionUpserts === 0);

  const touchStats = stats();
  const touchErr = await touchUnchangedLastSeen(unchangedWrites.client, unchangedPlan.unchanged.map((r) => r.id), touchStats);
  check('the unchanged row is heartbeated in one batched statement', unchangedWrites.log.batchedTouches.length === 1 && unchangedWrites.log.batchedTouches[0].ids.length === 1, unchangedWrites.log.batchedTouches);
  check('the heartbeat writes last_seen_at and nothing else',
    Object.keys(unchangedWrites.log.batchedTouches[0].payload).join() === 'last_seen_at', unchangedWrites.log.batchedTouches[0].payload);
  check('the heartbeat is counted, not counted as a content write',
    touchErr === null && touchStats.unchangedTouched === 1 && touchStats.updated === 0, touchStats);

  const changedWrites = fakeClient(rows);
  const changedStats = stats();
  const withDescription = changedPlan.toUpdate.map((row) => ({ ...row, original: { ...row.original, description: 'A job description.' } as any }));
  await updateExistingJobs(changedWrites.client, withDescription, changedStats, true, 0);
  check('a changed row still gets its full-row update', changedWrites.log.rowUpdates.length === 1 && changedStats.updated === 1, changedWrites.log.rowUpdates);
  check('a changed row still gets its description upsert', changedWrites.log.descriptionUpserts === 1);

  // ---- 6. Heartbeat batching and failure accounting -------------------------------------------
  const many = fakeClient(rows);
  const manyStats = stats();
  const ids = Array.from({ length: 120 }, (_, i) => `job-${i}`);
  await touchUnchangedLastSeen(many.client, ids, manyStats, 0);
  check('120 unchanged rows cost 3 statements, not 120',
    many.log.batchedTouches.length === 3 && many.log.batchedTouches.every((t) => t.ids.length <= 50), many.log.batchedTouches.map((t) => t.ids.length));
  check('every unchanged row is counted as touched', manyStats.unchangedTouched === 120, manyStats);

  const broken = fakeClient(rows, { touchFails: true });
  const brokenStats = stats();
  const brokenErr = await touchUnchangedLastSeen(broken.client, ids, brokenStats, 0);
  check('a failed heartbeat is reported, retried once, and counted as failed writes',
    brokenErr !== null && broken.log.batchedTouches.length === 6 && brokenStats.failed === 120, { brokenErr, touches: broken.log.batchedTouches.length, brokenStats });

  // ---- 7. A compared column the database does not have must not fail the source ----------------
  // The identity select now carries the compared columns. If one of them is not a column in this
  // database, the lookup must fall back to the identity-only select and treat every hit as changed
  // (the old behaviour), not throw and fail the source.
  const missingColumn = {
    from: () => ({
      select: (cols: string) => ({
        eq: (col: string, val: unknown) => ({
          in: async (_key: string, ids: string[]) => {
            if (cols.includes('salary_text')) return { data: null, error: { code: '42703', message: 'column jobs.salary_text does not exist' } };
            const matched = rows.filter((r) => r[col] === val && ids.includes(String(r.source_job_id)));
            // The identity-only projection returns identity fields only, as PostgREST would.
            const projected = cols.includes('title')
              ? matched
              : matched.map((r) => ({ id: r.id, source: r.source, source_job_id: r.source_job_id, source_id: r.source_id }));
            return { data: projected, error: null };
          },
        }),
      }),
    }),
  };
  const fallback = await findExistingJobs(missingColumn as any, [payloadRow() as any], { canonical: true, compareColumns });
  check('a missing compared column falls back to the identity lookup instead of failing the source',
    fallback.length === 1 && fallback[0]?.id === 'job-1', fallback);
  check('with no compared values every hit is treated as changed, never as unchanged',
    planExistingWrites([payloadRow()], [payloadRow() as any], fallback, compareColumns).unchanged.length === 0);

  // ---- 7. Static guard: the batch loop must not go back to updating every hit ------------------
  const fs = await import('fs');
  const path = await import('path');
  const ingestSrc = fs.readFileSync(path.join(process.cwd(), 'scripts', 'ingest.ts'), 'utf8');
  check('the batch loop plans writes instead of pushing every hit into toUpdate',
    ingestSrc.includes('planExistingWrites(jobsPayload, batchChunk, existing, compareColumns)'));
  check('the old unconditional update path is gone',
    !/if \(hit\) \{\s*\/\/ Keep the existing row's source[\s\S]{0,200}toUpdate\.push/.test(ingestSrc));

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
