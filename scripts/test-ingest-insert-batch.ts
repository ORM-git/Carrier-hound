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
import { insertNewJobs, __getDegradedFeaturesForTests, __setDegradedFeatureForTests } from './ingest';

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

function fakeClient(opts: { batch: Reply[]; batchFn?: (rows: any[]) => Reply; single: (item: any) => Reply }) {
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
              // batchFn answers from the rows themselves, which is what a cell needs to put one poison row in a
              // batch and watch where it ends up; the queue form can only say that every batch failed.
              const reply = opts.batchFn
                ? opts.batchFn(rows)
                : opts.batch[Math.min(log.batchCalls, opts.batch.length - 1)];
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
function fakeWithWrites(opts: { batch: Reply[]; single: (item?: any) => Reply; descriptions?: Reply[] }) {
  const log: any = { batchCalls: 0, singleCalls: 0, descriptions: 0, scoringWrites: 0, lastScoring: null as any };
  const client = {
    from(table: string) {
      if (table === 'job_descriptions') {
        return {
          upsert: async () => {
            const reply = opts.descriptions
              ? opts.descriptions[Math.min(log.descriptions, opts.descriptions.length - 1)]
              : { error: null };
            log.descriptions++;
            return reply;
          },
        };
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
            maybeSingle: async () => { log.singleCalls++; return opts.single(_rows[0]); },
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

  // ---- 2. Two timeouts: the batch is split, not abandoned --------------------------------------------
  // The promise changed on 29 Dec 2026 and this cell changed with it. It used to require that a second timeout sent
  // all three rows through single-row statements. It now requires that a failing batch is split in halves and each
  // half is tried as a batch, because one bad row should cost its own statement and not every other row on the board
  // its batching: BAYADA Home Health Care wrote 43 new rows with 100 statements, one per row and one per body, and
  // that is what a whole-batch fallback costs. What did NOT change: a row that lands is counted once, and a row that
  // fails is counted once. This fixture fails every batch, so every row ends up single - the right answer for a
  // batch that cannot be inserted whole, and the case this cell now covers.
  const two = fakeClient({ batch: [{ error: TIMEOUT }, { error: TIMEOUT }], single: (it) => ({ data: { id: `id-${it.source_job_id}`, source_job_id: it.source_job_id } }) });
  const twoStats = stats();
  await run(two.client, items(3), twoStats);
  check('a batch that times out twice is split in halves rather than sent row by row', two.log.batchCalls > 2, two.log);
  check('and the rows that land are counted once each', two.log.singleCalls === 3 && twoStats.inserted === 3 && twoStats.failed === 0, { ...two.log, ...twoStats });


  // ---- 3. A non-timeout batch error is never retried as a whole ---------------------------------------
  // The promise that still holds: a conflict is not retried, and it is not retried forever either. What changed
  // (29 Dec 2026) is the shape of the isolation. The batch is split, so a half that contains no conflict is retried
  // as a batch and only the offending half is split again - a deliberate behaviour change, because that is what
  // keeps one poison row from costing the whole board its batching. On this two-row fixture both halves are single
  // rows, so there is nothing left to batch: one batch statement, then one statement per row.
  const conflict = fakeClient({ batch: [{ error: { code: '23505', message: 'duplicate key value violates unique constraint "jobs_source_job_unique"' } }], single: (it) => ({ data: { id: `id-${it.source_job_id}`, source_job_id: it.source_job_id } }) });
  const conflictStats = stats();
  await run(conflict.client, items(2), conflictStats);
  check('a conflict on the batch is not retried as a whole', conflict.log.batchCalls <= 2, conflict.log);
  check('and the rows are isolated one statement each', conflict.log.singleCalls === 2 && conflictStats.inserted === 2, { ...conflict.log, ...conflictStats });

  // ---- 3b. One poison row costs its own statement, not the board's batching ---------------------------
  // The point of the change, stated as a cell. Eight rows, one of which conflicts: the other seven still go out in
  // batch statements, and the poison row alone pays the single-row price. The old shape wrote eight single-row
  // statements and one failed batch to discover the same thing.
  const poison = fakeClient({
    batch: [],
    batchFn: (rows: any[]) => rows.some((r: any) => r.source_job_id === 'j4')
      ? { error: { code: '23505', message: 'duplicate key value violates unique constraint "jobs_source_job_unique"' } }
      : { data: rows.map((r: any) => ({ id: `id-${r.source_job_id}`, source_job_id: r.source_job_id })) },
    single: (it) => it.source_job_id === 'j4'
      ? { error: DUPLICATE }
      : { data: { id: `id-${it.source_job_id}`, source_job_id: it.source_job_id } },
  });
  const poisonStats = stats();
  await run(poison.client, items(8), poisonStats);
  check('one poison row in a batch of 8 is isolated and the other seven still land',
    poisonStats.inserted === 7 && poisonStats.duplicateSkipped === 1, poisonStats);
  // The count, spelled out so a later reader can check it against the shape rather than trust it: one batch of 8,
  // two halves of 4, two halves of 2, and the failing pair isolated to one statement each - six batch statements and
  // two single ones. Before this change the same fixture cost one failed batch and eight single-row statements.
  check('and the poison row costs two statements while the other seven cost six, not eight single rows',
    poison.log.batchCalls === 6 && poison.log.singleCalls === 2, poison.log);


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

  // ---- 7. A row that already has a value is not written again -----------------------------------------
  const already = fakeWithWrites({
    batch: [{ data: [{ id: 'id-1', source_job_id: 'j1', scoring_inputs: { v: 1, skills: ['x'], requiredYearsMin: 3 } }] }],
    single: () => ({ error: null }),
  });
  await insertNewJobs(
    already.client,
    [{ source_job_id: 'j1', title: 'Bilingual Family Support Worker', description: BODY, apply_url: 'u2' }],
    stats(),
    { hasJobDescriptionsTable: true, batchChunk: [{ source_job_id: 'j1', title: 'Bilingual Family Support Worker', description: BODY, source: 'paylocity', category: 'other' } as any], retryDelayMs: 0 }
  );
  check('the common path - a row that already has a value - does no extra write at all', already.log.scoringWrites === 0, already.log);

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

  // ---- 9b. The merged description path still covers a row that landed through the fallback -------------
  // Commit 2 of this card deleted the single-row description upsert: a row that lands through the isolation pass now
  // gets its body from the same batched upsert as every other row. That is a merge, not a coverage loss, and this
  // cell is the difference between the two - two rows land one statement at a time, and their bodies go out in one
  // upsert rather than two. Without it, "the call site disappeared" could only be argued from reading the code.
  const merged = fakeWithWrites({
    batch: [{ error: TIMEOUT }, { error: TIMEOUT }],
    single: (it: any) => ({ data: { id: `id-${it.source_job_id}`, source_job_id: it.source_job_id, scoring_inputs: { v: 1, skills: ['x'], requiredYearsMin: 3 } } }),
  });
  const mergedStats = stats();
  await insertNewJobs(
    merged.client,
    items(2),
    mergedStats,
    { hasJobDescriptionsTable: true, batchChunk: items(2).map((it) => ({ ...it, description: BODY, source: 'paylocity', category: 'other' })) as any, retryDelayMs: 0 }
  );
  check('two rows that land through the fallback are counted inserted', mergedStats.inserted === 2 && mergedStats.failed === 0, mergedStats);
  check('and their bodies go out in one upsert, not one per row', merged.log.descriptions === 1, merged.log);

  // ---- 10. A description write that fails twice is reported, not swallowed ---------------------------
  // What this pins (2 Jan 2027): the job_descriptions upsert's result was never read, so one failed batch lost every
  // text it carried and the run reported "inserted 2, errors none". A statement timeout is the live shape.
  const VALUE = { v: 1, skills: ['x'], requiredYearsMin: 3 };
  const twoRows = { data: [{ id: 'id-1', source_job_id: 'j1', scoring_inputs: VALUE }, { id: 'id-2', source_job_id: 'j2', scoring_inputs: VALUE }] };
  __setDegradedFeatureForTests('job descriptions', null);
  const lostDesc = fakeWithWrites({ batch: [twoRows], single: () => ({ error: null }), descriptions: [{ error: TIMEOUT }] });
  const lostStats = stats();
  await insertNewJobs(lostDesc.client, items(2), lostStats, {
    hasJobDescriptionsTable: true,
    batchChunk: items(2).map((it) => ({ ...it, description: BODY, source: 'paylocity', category: 'other' })) as any,
    retryDelayMs: 0,
  });
  check('a description write that times out twice reports the two texts it lost', lostStats.descriptionsLost === 2, lostStats);
  check('and it is retried once before the loss is counted', lostDesc.log.descriptions === 2, lostDesc.log);
  check('and the run names it as a degraded feature, not only a count',
    /timeout|57014/i.test(String(__getDegradedFeaturesForTests().get('job descriptions') ?? '')),
    [...__getDegradedFeaturesForTests()]);
  check('and a lost text is not counted as a failed job', (lostStats.failed || 0) === 0 && lostStats.inserted === 2, lostStats);

  // ---- 11. The retry that works loses nothing ---------------------------------------------------------
  __setDegradedFeatureForTests('job descriptions', null);
  const recovered = fakeWithWrites({ batch: [twoRows], single: () => ({ error: null }), descriptions: [{ error: TIMEOUT }, { error: null }] });
  const recoveredStats = stats();
  await insertNewJobs(recovered.client, items(2), recoveredStats, {
    hasJobDescriptionsTable: true,
    batchChunk: items(2).map((it) => ({ ...it, description: BODY, source: 'paylocity', category: 'other' })) as any,
    retryDelayMs: 0,
  });
  check('a description write that times out once and then lands loses nothing',
    !recoveredStats.descriptionsLost && !__getDegradedFeaturesForTests().get('job descriptions') && recovered.log.descriptions === 2,
    { ...recovered.log, ...recoveredStats });

  // ---- 12. A row that landed with no text is counted, and is not a loss --------------------------------
  // The other half of the same hole: a row inserted with no job_descriptions row at all (an empty description) was
  // invisible. It is counted per source, and it must never be read as a lost write.
  __setDegradedFeatureForTests('job descriptions', null);
  const noText = fakeWithWrites({
    batch: [{ data: [{ id: 'id-1', source_job_id: 'j1', scoring_inputs: VALUE }] }],
    single: () => ({ error: null }),
  });
  const noTextStats = stats();
  await insertNewJobs(noText.client, [{ source_job_id: 'j1', title: 'Engineer', apply_url: 'u1' }], noTextStats, {
    hasJobDescriptionsTable: true,
    batchChunk: [{ source_job_id: 'j1', title: 'Engineer', source: 'careerplug', category: 'other' } as any],
    retryDelayMs: 0,
  });
  check('a row inserted with no text at all is counted for its source', noTextStats.insertedWithNoText === 1, noTextStats);
  check('and it is not counted as a lost text', !noTextStats.descriptionsLost && noText.log.descriptions === 0,
    { ...noText.log, ...noTextStats });

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
