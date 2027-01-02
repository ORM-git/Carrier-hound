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
  touchHeldDeadLinks,
  touchUnchangedLastSeen,
  updateExistingJobs,
  buildJobUpdatePayload,
  buildJobUpdateFields,
  upsertLegacyTypedJobs,
  heartbeatRetryBudget,
  resetHeartbeatRetryBudget,
  lockRetry,
  retryDelayFor,
  evaluateWriteErrorBudget,
  recordIngestRun,
  __setIngestRunsCapabilityForTests,
  rowsInSourceForBudget,
  writeErrorBudget,
  shouldFailShard,
  isFullRunForExpiry,
  countDetailBodies,
} from './ingest';
import { comparableJobColumns, diffJobFields, isUnstatedPayloadValue } from './utils/jobContentFingerprint';
import { findExistingJobs } from './utils/canonicalJobWrite';
import { CATEGORY_MODEL_VERSION } from './utils/sanitizer';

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

function fakeClient(
  rows: Array<Record<string, unknown>>,
  opts: { touchFails?: boolean | number; failCode?: string } = {}
) {
  // touchFails: true = every touch fails; a number = that many touches fail before one succeeds.
  let touchFailuresLeft = opts.touchFails === true ? Infinity : (opts.touchFails || 0);
  const log: WriteLog = { rowUpdates: [], batchedTouches: [], descriptionUpserts: 0 };
  const client = {
    from(table: string) {
      if (table === 'job_descriptions') {
        return {
          // The update path reads the stored bodies before writing, so a shorter incoming text cannot replace a
          // fuller stored one. This fixture stores none, so every incoming body is written as it was before.
          select: (_cols: string) => ({
            in: async (_key: string, _ids: string[]) => ({ data: [], error: null }),
          }),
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
          eq: (_col: string, id: string) => ({
            // The guarded path: .lt('last_seen_at', stamp).select('id') answers with the rows it actually wrote, so
            // a write the guard filters out comes back as an empty array, which is what the caller counts.
            lt: (_col2: string, stamp: string) => ({
              select: async (_cols: string) => {
                const stored = rows.find((r) => r.id === id);
                const wins = !stored || String(stored.last_seen_at ?? '') < String(stamp);
                if (wins) log.rowUpdates.push({ id, payload });
                return { data: wins ? [{ id }] : [], error: null };
              },
            }),
            // A client that answers without representation (older tests, other callers): no rows back, no verdict.
            then: (resolve: (v: any) => any) => {
              log.rowUpdates.push({ id, payload });
              return resolve({ error: null });
            },
          }),
          in: (_col: string, ids: string[]) => {
            // Row 46: production sends .in('id', chunk).lt('last_seen_at', stamp) so the heartbeat can only move
            // last_seen_at forward. The fake answers both shapes: a caller that awaits the .in() chain directly,
            // and one that adds the guard first.
            const settle = () => {
              log.batchedTouches.push({ ids, payload });
              if (touchFailuresLeft > 0) {
                touchFailuresLeft--;
                const code = opts.failCode || '57014';
                const message = code === '57014' ? 'canceling statement due to statement timeout'
                  : code === '55P03' ? 'canceling statement due to lock timeout'
                    : 'duplicate key value violates unique constraint';
                return { error: { code, message } };
              }
              return { error: null };
            };
            const chain: any = {
              lt: (_col2: string, _stamp: string) => ({ then: (resolve: (v: any) => any) => resolve(settle()) }),
              then: (resolve: (v: any) => any) => resolve(settle()),
            };
            return chain;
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

  const noType = payloadRow({ job_type: null });
  check('unknown incoming employment type cannot erase any stored type on update',
    !('job_type' in buildJobUpdatePayload(noType)));
  check('stated contract and internship are retained in updates',
    buildJobUpdatePayload(payloadRow({ job_type: 'contract' })).job_type === 'contract' &&
    buildJobUpdatePayload(payloadRow({ job_type: 'internship' })).job_type === 'internship');
  check('unknown type is explicit null on insert',
    planExistingWrites([noType], [noType as any], [undefined], compareColumns).toInsert[0].job_type === null);

  const chunk = [
    payloadRow({ source_job_id: 'typed-a', job_type: 'part-time' }),
    payloadRow({ source_job_id: 'unknown-b', job_type: null }),
    payloadRow({ source_job_id: 'typed-c', job_type: 'contract' }),
  ];
  const bulkCalls: Array<{ ids: unknown[]; key: string }> = [];
  let bulkError: { message: string } | null = null;
  const bulkClient = {
    from: (_table: string) => ({ upsert: (rows: typeof chunk, opts: { onConflict: string }) => ({
      select: async () => {
        bulkCalls.push({ ids: rows.map(row => row.source_job_id), key: opts.onConflict });
        return {
          data: bulkError ? null : rows.map(row => ({ id: `db-${row.source_job_id}`, source_job_id: row.source_job_id })),
          error: bulkError,
        };
      },
    }) }),
  };
  const legacySchema = { hasSourceIdColumn: false, hasVerifiedColumn: false };
  const split = await upsertLegacyTypedJobs(bulkClient, chunk, legacySchema);
  check('mixed legacy batch bulk-upserts only typed rows with the original conflict key',
    bulkCalls.length === 1 && bulkCalls[0].ids.join() === 'typed-a,typed-c' &&
    bulkCalls[0].key === 'source,source_job_id' && split.written === 2 &&
    split.rows.map(row => row.source_job_id).join() === 'typed-a,typed-c');
  check('remaining identity indexes point to the correct original unknown posting',
    split.remainingIndexes?.map(i => chunk[i].source_job_id).join() === 'unknown-b');
  const allTyped = await upsertLegacyTypedJobs(bulkClient, [chunk[0], chunk[2]], legacySchema);
  check('fully typed legacy batch has no identity remainder', allTyped.remainingIndexes?.length === 0 && allTyped.written === 2);
  for (const [label, rows, opts] of [
    ['all unknown', [chunk[1]], legacySchema],
    ['canonical schema', chunk, { ...legacySchema, hasSourceIdColumn: true }],
    ['discovery-date schema', chunk, { ...legacySchema, hasVerifiedColumn: true }],
    ['unknown date', [chunk[0], { ...chunk[1], posted_at: null }], legacySchema],
    ['nonuniform applicant keys', [{ ...chunk[0], applicant_count: 5 }, chunk[1]], legacySchema],
  ] as const) {
    const before = bulkCalls.length;
    const result = await upsertLegacyTypedJobs(bulkClient, [...rows], opts);
    check(`${label} leaves the entire batch on the identity path without a bulk call`,
      bulkCalls.length === before && result.remainingIndexes === undefined && result.written === 0);
  }
  bulkError = { message: 'simulated upsert failure' };
  const failedSplit = await upsertLegacyTypedJobs(bulkClient, chunk, legacySchema);
  check('failed typed upsert falls back to the entire original batch, not only unknown rows',
    failedSplit.remainingIndexes === undefined && failedSplit.written === 0 && failedSplit.rows.length === 0);

  // ---- 4. planExistingWrites: unchanged vs update vs insert -----------------------------------
  const rows = [storedRow()];
  const { client } = fakeClient(rows);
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

  // The FIELDS that reactivation writes (2 Jan 2027). The cell above proves the plan; this one proves the payload,
  // because the rules version reaches an update only through buildJobUpdatePayload spreading the same item an insert
  // would write. A refactor that drops that spread would leave a reactivated row carrying whatever version it expired
  // with, silently: the row comes back live, the plan still says 'not-live', and nothing in this suite would notice.
  // Asserted on the fields rather than on "a write happened", which is already covered above.
  const oldVersionStored = storedRow({ is_active: false, status: 'expired', category_model_version: '2026-12-14.2' });
  const provenancePayload = payloadRow({ category: 'engineering', category_source: 'rules', category_model_version: CATEGORY_MODEL_VERSION });
  const provenancePlan = planExistingWrites([provenancePayload], [provenancePayload as any],
    await findExistingJobs(fakeClient([oldVersionStored]).client, [provenancePayload as any], { canonical: true, compareColumns }),
    compareColumns);
  const reactivatedFields = provenancePlan.toUpdate[0]
    ? buildJobUpdateFields(provenancePlan.toUpdate[0].item, '2027-01-02T00:00:00.000Z')
    : {};
  // No `!== '2026-12-14.2'` clause here on purpose: CATEGORY_MODEL_VERSION is a literal type, so the compiler proves
  // that comparison can never be equal (TS2367) and rejects it as unintentional - which also means it could never fail.
  // The positive equality plus the stored row differing from it is what carries the check.
  check('a reactivated row is written with its category, its provenance and the CURRENT rules version',
    reactivatedFields.category === 'engineering'
      && reactivatedFields.category_source === 'rules'
      && reactivatedFields.category_model_version === CATEGORY_MODEL_VERSION
      && reactivatedFields.is_active === true,
    reactivatedFields);

  // ---- 4b. A row's posting date never moves FORWARD (owner, 15 Dec) ---------------------------
  // The Python lane (scripts/scraper/engine.py) has carried this rule since d581d6c18; the TS lane
  // wrote whatever date the source sent over the stored one. Same three outcomes here.
  const lookupColumns = Array.from(new Set([...compareColumns, 'posted_at', 'first_seen_at']));
  const storedDated = storedRow({ posted_at: '2026-12-08T02:32:24+00:00', first_seen_at: '2026-12-08T02:32:24+00:00' });
  const datedExisting = await findExistingJobs(fakeClient([storedDated]).client, [payloadRow() as any], { canonical: true, compareColumns: lookupColumns });
  check('the identity lookup carries the stored date and first_seen_at for the clamp',
    datedExisting[0]?.row?.posted_at === '2026-12-08T02:32:24+00:00' && datedExisting[0]?.row?.first_seen_at === '2026-12-08T02:32:24+00:00', datedExisting[0]?.row);

  const forwardPayload = payloadRow({ posted_at: '2026-12-15T00:31:33.000Z' });
  const forwardPlan = planExistingWrites([forwardPayload], [forwardPayload as any], datedExisting, compareColumns);
  check('a later source date on a re-ingest is not a change at all: the row plans as unchanged',
    forwardPlan.toUpdate.length === 0 && forwardPlan.unchanged.length === 1, forwardPlan.toUpdate);

  const forwardPlusTitle = payloadRow({ posted_at: '2026-12-15T00:31:33.000Z', title: 'Engineer II' });
  const forwardPlusPlan = planExistingWrites([forwardPlusTitle], [forwardPlusTitle as any], datedExisting, compareColumns);
  check('a row updated for another reason does not also take the later date',
    forwardPlusPlan.toUpdate.length === 1 && forwardPlusPlan.toUpdate[0].changedColumns?.join() === 'title', forwardPlusPlan.toUpdate[0]);
  const forwardWrite = fakeClient([storedDated]);
  await updateExistingJobs(forwardWrite.client, forwardPlusPlan.toUpdate, stats(), false, 0);
  check('the write keeps the stored posting date, and writes the real change',
    Date.parse(String(forwardWrite.log.rowUpdates[0]?.payload.posted_at)) === Date.parse('2026-12-08T02:32:24+00:00') && forwardWrite.log.rowUpdates[0]?.payload.title === 'Engineer II',
    forwardWrite.log.rowUpdates[0]?.payload);

  const backwardPayload = payloadRow({ posted_at: '2026-11-30T00:00:00.000Z' });
  const backwardPlan = planExistingWrites([backwardPayload], [backwardPayload as any], datedExisting, compareColumns);
  check('a backwards correction still plans an update naming posted_at',
    backwardPlan.toUpdate.length === 1 && backwardPlan.toUpdate[0].changedColumns?.join() === 'posted_at', backwardPlan.toUpdate[0]);
  const backwardWrite = fakeClient([storedDated]);
  await updateExistingJobs(backwardWrite.client, backwardPlan.toUpdate, stats(), false, 0);
  check('the backwards correction is what the write carries',
    Date.parse(String(backwardWrite.log.rowUpdates[0]?.payload.posted_at)) === Date.parse('2026-11-30T00:00:00Z'), backwardWrite.log.rowUpdates[0]?.payload);

  const undatedStored = storedRow({ posted_at: null, first_seen_at: '2026-12-01T00:00:00+00:00' });
  const undatedExisting = await findExistingJobs(fakeClient([undatedStored]).client, [payloadRow() as any], { canonical: true, compareColumns: lookupColumns });
  const olderThanFirstSeen = payloadRow({ posted_at: '2026-11-20T00:00:00.000Z' });
  const olderPlan = planExistingWrites([olderThanFirstSeen], [olderThanFirstSeen as any], undatedExisting, compareColumns);
  const olderWrite = fakeClient([undatedStored]);
  await updateExistingJobs(olderWrite.client, olderPlan.toUpdate, stats(), false, 0);
  check('an undated row takes the source date when that date precedes first_seen_at',
    Date.parse(String(olderWrite.log.rowUpdates[0]?.payload.posted_at)) === Date.parse('2026-11-20T00:00:00Z'), olderWrite.log.rowUpdates[0]?.payload);

  const newerThanFirstSeen = payloadRow({ posted_at: '2026-12-15T00:31:33.000Z' });
  const newerPlan = planExistingWrites([newerThanFirstSeen], [newerThanFirstSeen as any], undatedExisting, compareColumns);
  const newerWrite = fakeClient([undatedStored]);
  await updateExistingJobs(newerWrite.client, newerPlan.toUpdate, stats(), false, 0);
  check('an undated row does not take a date later than its own first_seen_at',
    Date.parse(String(newerWrite.log.rowUpdates[0]?.payload.posted_at)) === Date.parse('2026-12-01T00:00:00+00:00'), newerWrite.log.rowUpdates[0]?.payload);

  const unknownPayload = payloadRow({ posted_at: null });
  const unknownPlan = planExistingWrites([unknownPayload], [unknownPayload as any], datedExisting, compareColumns);
  const unknownWrite = fakeClient([storedDated]);
  await updateExistingJobs(unknownWrite.client, unknownPlan.toUpdate, stats(), false, 0);
  check('an unknown source date writes no posting date over the stored one',
    unknownPlan.toUpdate.length === 0 && unknownWrite.log.rowUpdates.length === 0, { plan: unknownPlan.toUpdate, log: unknownWrite.log.rowUpdates });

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
  // last_seen_at plus expires_at, and nothing else: the heartbeat is not a content write, but it does re-stamp
  // the expiry of a job the fetch still lists (scripts/test-ingest-expiry-refresh.ts proves the date moves).
  check('the heartbeat writes the liveness stamps and nothing else',
    Object.keys(unchangedWrites.log.batchedTouches[0].payload).sort().join() === 'expires_at,last_seen_at', unchangedWrites.log.batchedTouches[0].payload);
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
  check('a heartbeat that stays timed out is retried within the ladder, then counted as failed writes',
    brokenErr !== null && broken.log.batchedTouches.length === 9 && brokenStats.failed === 120, { brokenErr, touches: broken.log.batchedTouches.length, brokenStats });
  check('and as three failed statements, not 120: the budget is judged on statements',
    brokenStats.failedStatements === 3, brokenStats);

  // A transient statement timeout on the heartbeat must not fail a shard: 50 rows of budget per failed chunk
  // exceeds max(1, floor(rows * 0.01)) for any source under 5,000 rows, so a single timeout that is not retried
  // would fail the whole shard. A genuine lookup failure still fails (see findExistingJobs below).
  const flaky = fakeClient(rows, { touchFails: 1, failCode: '57014' });
  const flakyStats = stats();
  const flakyErr = await touchUnchangedLastSeen(flaky.client, ids, flakyStats, 0, undefined, 'flaky');
  check('one 57014 on a heartbeat is retried and does not fail the source',
    flakyErr === null && flakyStats.failed === 0 && flakyStats.unchangedTouched === 120,
    { flakyErr, touches: flaky.log.batchedTouches.length, flakyStats });

  const permanent = fakeClient(rows, { touchFails: Infinity, failCode: '57014' });
  const permanentStats = stats();
  const permanentErr = await touchUnchangedLastSeen(permanent.client, ids, permanentStats, 0, undefined, 'permanent');
  check('a heartbeat that keeps timing out still reports a failure after the ladder',
    permanentErr !== null && permanentStats.failed === 120 && permanent.log.batchedTouches.length === 9,
    { permanentErr, touches: permanent.log.batchedTouches.length, permanentStats });

  const other = fakeClient(rows, { touchFails: Infinity, failCode: '23505' });
  const otherStats = stats();
  await touchUnchangedLastSeen(other.client, ids, otherStats, 0, undefined, 'other');
  check('a non-timeout heartbeat error is not retried',
    other.log.batchedTouches.length === 3 && otherStats.failed === 120,
    { touches: other.log.batchedTouches.length, otherStats });

  // A lock timeout is 55P03, not 57014. PostgREST's roles carry lock_timeout=5s, so this is the error a shard
  // actually meets when another writer holds a row - and before this, the heartbeat path never retried it.
  const lockSaved = lockRetry.delayMs;
  lockRetry.delayMs = 0;  // the wait is the behaviour; the test does not spend it
  const locked = fakeClient(rows, { touchFails: 1, failCode: '55P03' });
  const lockedStats = stats();
  const lockedErr = await touchUnchangedLastSeen(locked.client, ids, lockedStats, 0, undefined, 'locked');
  check('one lock timeout on a heartbeat is retried and does not fail the source',
    lockedErr === null && lockedStats.failed === 0 && lockedStats.unchangedTouched === 120,
    { lockedErr, touches: locked.log.batchedTouches.length, lockedStats });

  const lockDead = fakeClient(rows, { touchFails: true, failCode: '55P03' });
  const lockDeadStats = stats();
  const lockDeadErr = await touchUnchangedLastSeen(lockDead.client, ids, lockDeadStats, 0, undefined, 'lockdead');
  check('a lock timeout that keeps happening gets one retry, then three failed statements, and the message says how many attempts ran',
    lockDeadErr !== null && lockDeadStats.failed === 120 && lockDeadStats.failedStatements === 3
      && lockDead.log.batchedTouches.length === 6
      && /after 2 attempt\(s\)/.test(lockDeadErr),
    { lockDeadErr, touches: lockDead.log.batchedTouches.length, lockDeadStats });
  lockRetry.delayMs = lockSaved;

  // The wait is the behaviour: the suite zeroes lockRetry.delayMs to run fast, so without this check deleting the
  // wait leaves everything green. A lock timeout means another writer held the row for the role's whole 5s window.
  check('the lock wait outlasts the 5s lock window, and a statement timeout keeps the cheap ladder',
    lockRetry.delayMs >= 5000
      && retryDelayFor({ code: '55P03' }, 0, 500) === lockRetry.delayMs
      && retryDelayFor({ code: '55P03' }, 1, 500) === lockRetry.delayMs
      && retryDelayFor({ code: '57014' }, 0, 500) === 500
      && retryDelayFor({ code: '57014' }, 1, 500) === 1000,
    { lockDelay: lockRetry.delayMs, lock: retryDelayFor({ code: '55P03' }, 0, 500), statement: retryDelayFor({ code: '57014' }, 1, 500) });

  const capped = fakeClient(rows, { touchFails: Infinity, failCode: '57014' });
  const cappedStats = stats();
  heartbeatRetryBudget.remaining = 0;
  await touchUnchangedLastSeen(capped.client, ids, cappedStats, 0, undefined, 'capped');
  resetHeartbeatRetryBudget();
  check('the per-run retry budget stops retrying, so a bad minute of IO cannot lengthen the shard',
    capped.log.batchedTouches.length === 3, { touches: capped.log.batchedTouches.length });

  // ---- 7. The write-error budget counts heartbeats as writes -----------------------------------
  // A source whose rows are all unchanged still writes one heartbeat statement per 50 rows. Judged
  // on inserted+updated alone it would be a source of 0 rows with a budget of 1, so the first
  // transient timeout on a 50-row chunk would fail the shard.
  const allUnchanged = { inserted: 0, updated: 0, skipped: 0, failed: 0, unchanged: 1000 };
  check('1,000 unchanged rows are 1,000 rows for the budget, not zero',
    rowsInSourceForBudget(allUnchanged) === 1000, rowsInSourceForBudget(allUnchanged));
  check('so the budget is 10, not the 1 an empty count would give',
    writeErrorBudget(rowsInSourceForBudget(allUnchanged)) === 10 && writeErrorBudget(0) === 1,
    { withUnchanged: writeErrorBudget(rowsInSourceForBudget(allUnchanged)), without: writeErrorBudget(0) });
  check('mixed sources still count every row the run wrote',
    rowsInSourceForBudget({ inserted: 5, updated: 7, skipped: 2, failed: 1, unchanged: 60 }) === 75);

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
    ingestSrc.includes('planExistingWrites(identityPayload, identityChunk, existing, compareColumns)'));
  check('the old unconditional update path is gone',
    !/if \(hit\) \{\s*\/\/ Keep the existing row's source[\s\S]{0,200}toUpdate\.push/.test(ingestSrc));
  // ---- 9. The update guard: a write that loses the race is skipped visibly, not silently ---------
  // Two overlapping runs can both read the same row as changed. The write is conditional on this run's fetch
  // stamp being newer than the row's stored last_seen_at, so the second writer cannot overwrite a row the first
  // one already refreshed. A write the guard filters out is counted, not dropped in silence.
  const lostRace = fakeClient([storedRow({ last_seen_at: '2099-01-01T00:00:00.000Z' })]);
  const lostStats = stats();
  await updateExistingJobs(lostRace.client, [{ id: 'job-1', item: payloadRow({ title: 'Engineer II' }) as any, original: payloadRow() as any }], lostStats, true, 0, 5);
  check('a row another run already refreshed is not overwritten',
    lostRace.log.rowUpdates.length === 0 && lostStats.updated === 0 && lostStats.failed === 0, { log: lostRace.log.rowUpdates, lostStats });
  check('the lost race is counted, not silently dropped',
    lostStats.raceSkipped === 1, lostStats);
  check('a lost race writes no description row either',
    lostRace.log.descriptionUpserts === 0, lostRace.log.descriptionUpserts);

  const wonRace = fakeClient([storedRow({ last_seen_at: '2020-01-01T00:00:00.000Z' })]);
  const wonStats = stats();
  await updateExistingJobs(wonRace.client, [{ id: 'job-1', item: payloadRow({ title: 'Engineer II' }) as any, original: payloadRow() as any }], wonStats, true, 0, 5);
  check('a row this run is newer than is written normally',
    wonRace.log.rowUpdates.length === 1 && wonStats.updated === 1 && !wonStats.raceSkipped, { log: wonRace.log.rowUpdates, wonStats });
  // ---- 10. The budget pair: one dead heartbeat chunk is tolerated at the boundary, and a failure that
  // keeps happening still fails the shard ---------------------------------------------------------
  // The production rule is three calls in this order (scripts/ingest.ts, per source):
  // rowsInSourceForBudget -> writeErrorBudget -> failed > budget -> summary.writeErrorBudgetExceeded ->
  // shouldFailShard. The tolerance exists so one transient timeout cannot cost a shard its whole ingest.
  // It must not extend to a failure that keeps happening, and it must not survive the row count losing
  // the unchanged rows: this section asserts both sides, so a regression in either direction is red.
  // The budget is judged on failed STATEMENTS, not on the rows a failed statement carried. One contended 50-id
  // heartbeat chunk is one failure; charging its fifty rows read a lock race as fifty bad rows and failed the shard.
  //
  // This calls the same function the ingest loop calls. It used to reimplement the comparison here, which meant a test
  // could stay green while the production line changed underneath it - the defect this section exists to catch.
  const budgetVerdict = (s: { inserted: number; updated: number; skipped: number; failed: number; failedStatements?: number; failedUnchanged?: number; unchanged?: number }) => {
    const verdict = evaluateWriteErrorBudget(s);
    return { rows: verdict.rowsInSource, budget: verdict.budget, statements: verdict.failedStatements, exceeded: verdict.exceeded };
  };

  resetHeartbeatRetryBudget();
  const boundaryIds = Array.from({ length: 4950 }, (_, i) => `job-${i}`);
  const boundary = fakeClient(rows, { touchFails: 3, failCode: '57014' });
  const boundaryStats = { ...stats(), unchanged: 4950 };
  const boundaryErr = await touchUnchangedLastSeen(boundary.client, boundaryIds, boundaryStats, 0, undefined, 'boundary');
  const boundaryVerdict = budgetVerdict(boundaryStats);
  check('one dead 50-id chunk at 4,950 unchanged rows is one failed statement of a 49 budget, and is tolerated',
    boundaryStats.failed === 50 && boundaryStats.failedStatements === 1 && boundaryStats.unchangedTouched === 4900
      && boundaryVerdict.rows === 4950 && boundaryVerdict.budget === 49 && boundaryVerdict.exceeded === false
      && shouldFailShard({ totalFailed: boundaryStats.failed, writeErrorBudgetExceeded: boundaryVerdict.exceeded }) === false,
    { boundaryErr, boundaryStats, boundaryVerdict });

  const short = fakeClient(rows, { touchFails: 3, failCode: '57014' });
  const shortStats = { ...stats(), unchanged: 4949 };
  await touchUnchangedLastSeen(short.client, boundaryIds.slice(0, 4949), shortStats, 0, undefined, 'short');
  const shortVerdict = budgetVerdict(shortStats);
  check('the same single dead chunk one row below the boundary is still tolerated, because it is still one statement',
    shortStats.failed === 50 && shortStats.failedStatements === 1
      && shortVerdict.rows === 4949 && shortVerdict.budget === 49 && shortVerdict.exceeded === false
      && shouldFailShard({ totalFailed: shortStats.failed, writeErrorBudgetExceeded: shortVerdict.exceeded }) === false,
    { shortStats, shortVerdict });

  // Falsification, asserted rather than described: judged on content writes alone the tolerated chunk
  // above is a source of 50 rows with a budget of 1, so it is fatal. Removing the unchanged rows from
  // rowsInSourceForBudget turns the two checks above red, which is the point of pinning the numbers.
  check('falsification: judged on the rows the failed statement carried, the same tolerated chunk is fatal',
    writeErrorBudget(1) === 1 && (50 > writeErrorBudget(1)) === true
      && boundaryVerdict.exceeded === false,
    { contentOnlyBudget: writeErrorBudget(1), boundaryStatements: boundaryVerdict.statements });

  resetHeartbeatRetryBudget();
  const persistent = fakeClient(rows, { touchFails: true, failCode: '57014' });
  const persistentStats = { ...stats(), unchanged: 5000 };
  await touchUnchangedLastSeen(persistent.client, Array.from({ length: 5000 }, (_, i) => `job-${i}`), persistentStats, 0, undefined, 'persistent');
  const persistentVerdict = budgetVerdict(persistentStats);
  check('a heartbeat failure that keeps happening still fails the shard and still vetoes expiry',
    persistentStats.failed === 5000 && persistentStats.failedStatements === 100 && persistentVerdict.exceeded === true
      && shouldFailShard({ totalFailed: persistentStats.failed, writeErrorBudgetExceeded: true }) === true
      && isFullRunForExpiry({
        isSeedRun: false, isShardedRun: false, sourceFilter: null, maxSourcesLimit: null, offset: 0, maxPerSource: null,
        summary: { writeErrorBudgetExceeded: true },
      }) === false,
    { persistentStats, persistentVerdict });

  // ---- 10c. The record agrees with the exit code ------------------------------------------------
  // recordIngestRun was never called by a test, so the status rule was unpinned: a run that crossed its budget but
  // inserted something first recorded "warning" with an empty error while shouldFailShard() was true and the process
  // exited 1. This drives the real function with a client that captures the row it would write.
  const runClient = () => {
    const captured: { inserted?: any; updated?: any } = {};
    const chain: any = {};
    const pass = () => chain;
    Object.assign(chain, {
      select: pass, order: pass, limit: pass, eq: pass, lt: pass, gte: pass, lte: pass, in: pass, is: pass,
      insert: async (rows: any[]) => { captured.inserted = rows[0]; return { error: null }; },
      update: (row: any) => { captured.updated = row; return chain; },
      then: (resolve: (v: any) => any) => resolve({ data: [], error: null }),
    });
    return { client: { from: () => chain } as any, captured };
  };
  const runSummary = (overrides: Record<string, unknown>) => ({
    startedAt: '2026-12-19T00:00:00.000Z',
    completedAt: '2026-12-19T00:01:00.000Z',
    durationSeconds: 60,
    dryRun: false,
    totalFetched: 0,
    totalInserted: 0,
    totalUpdated: 0,
    totalSkipped: 0,
    totalFailed: 0,
    sources: [{ sourceId: 'greenhouse:acme', sourceName: 'Acme', type: 'greenhouse', fetched: 0, normalized: 0, inserted: 0, updated: 0, skipped: 0, failed: 0 }],
    ...overrides,
  } as any);

  __setIngestRunsCapabilityForTests(true);
  const crossed = runClient();
  const crossedWritten = await recordIngestRun(crossed.client, runSummary({ totalInserted: 5, totalFailed: 50, writeErrorBudgetExceeded: true }), {
    isDryRun: false, isShardedRun: false, isScheduledRun: false,
  });
  check('a run that crossed its budget records failed, even though it inserted rows first',
    crossedWritten === true && crossed.captured.inserted?.status === 'failed',
    { crossedWritten, status: crossed.captured.inserted?.status, error: crossed.captured.inserted?.error });

  const toleratedRun = runClient();
  await recordIngestRun(toleratedRun.client, runSummary({ totalInserted: 5, totalFailed: 1, writeErrorBudgetExceeded: false }), {
    isDryRun: false, isShardedRun: false, isScheduledRun: false,
  });
  check('a failed write inside the budget still records warning, not failed',
    toleratedRun.captured.inserted?.status === 'warning', { status: toleratedRun.captured.inserted?.status });

  const cleanRun = runClient();
  await recordIngestRun(cleanRun.client, runSummary({ totalInserted: 5 }), {
    isDryRun: false, isShardedRun: false, isScheduledRun: false,
  });
  check('a clean run records success', cleanRun.captured.inserted?.status === 'success', { status: cleanRun.captured.inserted?.status });
  __setIngestRunsCapabilityForTests(false);

  // ---- 11. A body that was paid for and dropped is its own number -------------------------------
  // The detail pass fetches one body per posting for some adapters, and the body only exists on the row it was
  // written with. A row that is a duplicate, whose update fails, or that the run cap cuts keeps the request but
  // not the body, and the next visit pays again. Counted as "fetched" alone, that repeat cost is invisible.
  const bodyCounts = countDetailBodies(['a', 'b', 'c', 'd'], new Set(['a', 'c']));
  check('a fetched body that landed is counted as landed, not as dropped',
    bodyCounts.fetched === 4 && bodyCounts.landed === 2 && bodyCounts.dropped === 2, bodyCounts);
  check('every fetched body accounted for: landed plus dropped equals fetched',
    bodyCounts.landed + bodyCounts.dropped === bodyCounts.fetched, bodyCounts);
  const nothingWritten = countDetailBodies(['a', 'b'], new Set<string>());
  check('a run that wrote none of them reports all of them dropped rather than zero',
    nothingWritten.dropped === 2 && nothingWritten.landed === 0, nothingWritten);
  check('no detail bodies means no accounting to report', 
    JSON.stringify(countDetailBodies([], new Set())) === JSON.stringify({ fetched: 0, landed: 0, dropped: 0 }));

  // ---- A dead link stays closed while the source still lists it (row 173, 1 Jan 2027) -----------
  {
    const closed = (over: Record<string, unknown> = {}) => storedRow({ status: 'expired', is_active: false, expiry_reason: 'dead-link', ...over });
    const planFor = (row: Record<string, unknown>, item: Record<string, unknown> = payloadRow()) =>
      planExistingWrites([item], [{} as any], [{ id: 'job-1', source: 'greenhouse', row }], compareColumns);

    const held = planFor(closed());
    check('a listed job whose page is confirmed gone is not reopened', held.toUpdate.length === 0 && held.toInsert.length === 0 && held.unchanged.length === 0, held);
    check('and it is reported as held', held.heldDeadLinks.join() === 'job-1', held.heldDeadLinks);

    for (const reason of ['unseen', 'max-age', 'expires_at', null]) {
      const plan = planFor(closed({ expiry_reason: reason }));
      check(`a listed job closed for ${reason ?? 'no recorded reason'} is reopened as before`, plan.toUpdate.length === 1 && plan.heldDeadLinks.length === 0, plan);
    }
    const newLink = planFor(closed(), payloadRow({ apply_url: 'https://acme.test/2' }));
    check('a new link reopens the job', newLink.toUpdate.length === 1 && newLink.heldDeadLinks.length === 0, newLink);
    const live = planFor(storedRow({ expiry_reason: 'dead-link' }));
    check('a live row with a leftover reason is treated as live', live.unchanged.length === 1 && live.heldDeadLinks.length === 0, live);

    const { client, log } = fakeClient([]);
    const error = await touchHeldDeadLinks(client, ['job-1'], '2027-01-02T00:00:00.000Z');
    check('a held row gets last_seen_at and nothing that says it is live',
      error === null && JSON.stringify(log.batchedTouches) === JSON.stringify([{ ids: ['job-1'], payload: { last_seen_at: '2027-01-02T00:00:00.000Z' } }]), log.batchedTouches);
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
