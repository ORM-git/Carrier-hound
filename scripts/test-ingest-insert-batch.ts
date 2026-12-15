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

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
