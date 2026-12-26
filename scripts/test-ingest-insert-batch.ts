/**
 * The batch insert's retry, driven directly.
 *
 * Why this file exists: the retry was added to an inline block in the ingest loop, where no test could reach it.
 * A retry with no test is the kind of change that looks safe and then hides a double-write, so the block is now
 * insertNewJobs() and this drives it.
 *
 * Offline only: no database, no network. The fake client models the two call shapes the function makes - the batch
 * insert awaited directly, and the row-by-row fallback through .maybeSingle() - and records how many of each.
 *
 * Run: npx tsx scripts/test-ingest-insert-batch.ts
 */
import { insertNewJobs } from './ingest';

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

const TIMEOUT = { code: '57014', message: 'canceling statement due to statement timeout' };
const DUPLICATE = { code: '23505', message: 'duplicate key value violates unique constraint "jobs_apply_url_unique"' };

type Reply = { data?: any; error?: any };

function fakeClient(opts: { batch: Reply[]; single: (item: any) => Reply }) {
  const log = { batchCalls: 0, singleCalls: 0, descriptions: 0 };
  const client = {
    from(table: string) {
      if (table === 'job_descriptions') {
        return { upsert: async () => { log.descriptions++; return { error: null }; } };
      }
      return {
        insert: (rows: any[]) => ({
          select: (_cols: string) => ({
            maybeSingle: async () => {
              log.singleCalls++;
              return opts.single(rows[0]);
            },
            then: (resolve: any, reject: any) => {
              const reply = opts.batch[Math.min(log.batchCalls, opts.batch.length - 1)];
              log.batchCalls++;
              return Promise.resolve(reply).then(resolve, reject);
            },
          }),
        }),
      };
    },
  };
  return { client, log };
}

/**
 * The same fake, plus the two writes the late-body fill makes: a `jobs.update` per row that needs a value, and the
 * job_descriptions upsert. It records how many scoring_inputs writes happened and what the last one carried, so a
 * test can tell "no write" from "a write of nothing".
 */
function fakeWithWrites(opts: { batch: Reply[]; single: () => Reply }) {
  const log: any = { batchCalls: 0, singleCalls: 0, descriptions: 0, scoringWrites: 0, lastScoring: null as any };
  const client = {
    from(table: string) {
      if (table === 'job_descriptions') {
        return { upsert: async () => { log.descriptions++; return { error: null }; } };
      }
      return {
        select: (_cols: string) => ({ in: async () => ({ data: [], error: null }) }),
        update: (values: any) => ({
          eq: async () => {
            if (values && values.scoring_inputs) { log.scoringWrites++; log.lastScoring = values.scoring_inputs; }
            return { error: null };
          },
        }),
        insert: (_rows: any[]) => ({
          select: (_cols: string) => ({
            maybeSingle: async () => { log.singleCalls++; return opts.single(); },
            then: (resolve: any, reject: any) => {
              const reply = opts.batch[Math.min(log.batchCalls, opts.batch.length - 1)];
              log.batchCalls++;
              return Promise.resolve(reply).then(resolve, reject);
            },
          }),
        }),
      };
    },
  };
  return { client, log };
}

const stats = (): any => ({ sourceName: 'fixture', inserted: 0, updated: 0, failed: 0, skipped: 0 });
const items = (n: number) => Array.from({ length: n }, (_, i) => ({ source_job_id: `j${i + 1}`, title: 'Engineer' }));
const stored = (n: number) => items(n).map((it, i) => ({ id: `id-${i + 1}`, source_job_id: it.source_job_id }));
const run = (client: any, toInsert: any[], s: any) =>
  insertNewJobs(client, toInsert, s, { hasJobDescriptionsTable: false, batchChunk: [], retryDelayMs: 0 });

async function main() {
  // ---- 1. One statement timeout, then the batch lands ---------------------------------------------
  const one = fakeClient({ batch: [{ error: TIMEOUT }, { data: stored(2) }], single: () => ({ error: null }) });
  const oneStats = stats();
  await run(one.client, items(2), oneStats);
  check('a batch that times out once is retried, not decomposed', one.log.batchCalls === 2 && one.log.singleCalls === 0,
    one.log);
  check('and the rows are counted as inserted with no failures', oneStats.inserted === 2 && oneStats.failed === 0, oneStats);

  // ---- 2. Two timeouts: the fallback is doing what it is for ----------------------------------------
  const two = fakeClient({ batch: [{ error: TIMEOUT }, { error: TIMEOUT }], single: (it) => ({ data: { id: `id-${it.source_job_id}`, source_job_id: it.source_job_id } }) });
  const twoStats = stats();
  await run(two.client, items(3), twoStats);
  check('a batch that times out twice falls back to row by row', two.log.batchCalls === 2 && two.log.singleCalls === 3, two.log);
  check('and the rows that land are counted once each', twoStats.inserted === 3 && twoStats.failed === 0, twoStats);

  // ---- 3. A non-timeout batch error is never retried -------------------------------------------------
  const conflict = fakeClient({ batch: [{ error: { code: '23505', message: 'duplicate key value violates unique constraint "jobs_source_job_unique"' } }], single: (it) => ({ data: { id: `id-${it.source_job_id}`, source_job_id: it.source_job_id } }) });
  const conflictStats = stats();
  await run(conflict.client, items(2), conflictStats);
  check('a conflict on the batch is not retried: it goes straight to isolation', conflict.log.batchCalls === 1 && conflict.log.singleCalls === 2, conflict.log);

  // ---- 4. Inside the fallback, each row is judged on its own error ------------------------------------
  const mixed = fakeClient({
    batch: [{ error: TIMEOUT }, { error: TIMEOUT }],
    single: (it) => {
      if (it.source_job_id === 'j1') return { data: { id: 'id-1', source_job_id: 'j1' } };
      if (it.source_job_id === 'j2') return { error: DUPLICATE };
      return { error: { code: 'XX000', message: 'insert blew up' } };
    },
  });
  const mixedStats = stats();
  await run(mixed.client, items(3), mixedStats);
  check('a row owned by another identity is a duplicate skip, not a failure',
    mixedStats.duplicateSkipped === 1 && mixedStats.failed === 1 && mixedStats.inserted === 1, mixedStats);

  // ---- 5. Nothing to insert writes nothing ------------------------------------------------------------
  const none = fakeClient({ batch: [{ data: [] }], single: () => ({ error: null }) });
  const noneStats = stats();
  await run(none.client, [], noneStats);
  check('an empty chunk issues no statement at all', none.log.batchCalls === 0 && none.log.singleCalls === 0, none.log);

  // ---- 6. A body that arrives with the row but no value: derived at the description write ------------
  // Owner, 17 Dec: two paylocity rows landed with bodies of 1,634 and 3,722 characters and scoring_inputs null,
  // because the value is derived from the in-memory row and the gate refuses to derive from nothing. The row write
  // is unchanged; the fill happens beside the description write, and only for rows that came back without a value.
  const BODY = 'We are seeking a Bilingual Family Support Worker. The role requires a bachelor degree and at least ' +
    '3 years of experience supporting families in a community setting, including intake and home visits.';
  const shortBody = 'Short summary.';

  const late = fakeWithWrites({
    batch: [{ data: [{ id: 'id-1', source_job_id: 'j1', scoring_inputs: null }] }],
    single: () => ({ data: { id: 'id-1', source_job_id: 'j1', scoring_inputs: null } }),
  });
  await insertNewJobs(
    late.client,
    [{ source_job_id: 'j1', title: 'Bilingual Family Support Worker', description: BODY, apply_url: 'u1' }],
    stats(),
    { hasJobDescriptionsTable: true, batchChunk: [{ source_job_id: 'j1', title: 'Bilingual Family Support Worker', description: BODY, source: 'paylocity', category: 'other' } as any], retryDelayMs: 0 }
  );
  check('a row with a body and no value gets one at the description write', late.log.scoringWrites === 1, late.log);
  check('and the value it writes is the derived shape, not an empty object', !!late.log.lastScoring?.skills, late.log.lastScoring);

  // ---- 7. A row whose value records its body is not written again --------------------------------------
  // 25 Dec 2026: this fixture used to carry a value with no `from`, which made the case assert the freeze rule that
  // was removed - a value with no provenance was never re-derived, so the row could not improve. That shape is 7b now,
  // and this is the shape it becomes after one write: a value that records the body it came from, against an unchanged
  // body. This is the common path, and it must still cost nothing.
  const already = fakeWithWrites({
    batch: [{ data: [{ id: 'id-1', source_job_id: 'j1', scoring_inputs: { v: 1, skills: ['x'], requiredYearsMin: 3, from: BODY.length } }] }],
    single: () => ({ error: null }),
  });
  await insertNewJobs(
    already.client,
    [{ source_job_id: 'j1', title: 'Bilingual Family Support Worker', description: BODY, apply_url: 'u2' }],
    stats(),
    { hasJobDescriptionsTable: true, batchChunk: [{ source_job_id: 'j1', title: 'Bilingual Family Support Worker', description: BODY, source: 'paylocity', category: 'other' } as any], retryDelayMs: 0 }
  );
  check('the common path - a row whose value records its body - does no extra write at all', already.log.scoringWrites === 0, already.log);

  // ---- 7b. A value with no provenance is derived once, and comes back carrying one ----------------------
  // Red before 25 Dec: the old gate refused a value it could not judge, so this row wrote nothing and stayed at
  // whatever the pre-18-Dec derivation said forever.
  const noProvenance = fakeWithWrites({
    batch: [{ data: [{ id: 'id-1', source_job_id: 'j1', scoring_inputs: { v: 1, skills: ['x'], requiredYearsMin: 3 } }] }],
    single: () => ({ error: null }),
  });
  await insertNewJobs(
    noProvenance.client,
    [{ source_job_id: 'j1', title: 'Bilingual Family Support Worker', description: BODY, apply_url: 'u2' }],
    stats(),
    { hasJobDescriptionsTable: true, batchChunk: [{ source_job_id: 'j1', title: 'Bilingual Family Support Worker', description: BODY, source: 'paylocity', category: 'other' } as any], retryDelayMs: 0 }
  );
  check('a value with no provenance is derived exactly once', noProvenance.log.scoringWrites === 1, noProvenance.log);
  check('and the value written back records the body it came from', noProvenance.log.lastScoring?.from === BODY.length, noProvenance.log.lastScoring);

  // ---- 8. A body under the floor gets nothing: the gate is not loosened by this patch ------------------
  const under = fakeWithWrites({
    batch: [{ data: [{ id: 'id-1', source_job_id: 'j1', scoring_inputs: null }] }],
    single: () => ({ error: null }),
  });
  await insertNewJobs(
    under.client,
    [{ source_job_id: 'j1', title: 'Internships', description: shortBody, apply_url: 'u3' }],
    stats(),
    { hasJobDescriptionsTable: true, batchChunk: [{ source_job_id: 'j1', title: 'Internships', description: shortBody, source: 'paylocity', category: 'other' } as any], retryDelayMs: 0 }
  );
  check('a body under the 60-character floor is never derived from', under.log.scoringWrites === 0, under.log);

  // ---- 9. The same fill on the single-row fallback path ------------------------------------------------
  const single = fakeWithWrites({
    batch: [{ error: TIMEOUT }, { error: TIMEOUT }],
    single: () => ({ data: { id: 'id-9', source_job_id: 'j9', scoring_inputs: null } }),
  });
  await insertNewJobs(
    single.client,
    [{ source_job_id: 'j9', title: 'Family Support Worker', description: BODY, apply_url: 'u9' }],
    stats(),
    { hasJobDescriptionsTable: true, batchChunk: [{ source_job_id: 'j9', title: 'Family Support Worker', description: BODY, source: 'paylocity', category: 'other' } as any], retryDelayMs: 0 }
  );
  check('the row-by-row fallback fills the value too, not only the batch', single.log.scoringWrites === 1, single.log);

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
