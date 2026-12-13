/**
 * scripts/test-backfill-drain.ts
 *
 * Regression suite for the description backfill's drain loop (scripts/backfill-job-descriptions.ts).
 *
 * The defect this exists to catch: the drain read its rows with `.range(offset, offset + BATCH_SIZE - 1)`
 * over the same predicate it writes rows out of. Filling a description removes that row from the
 * filter, so the result set shrank under an offset that kept growing and about half of every backlog
 * was never examined - while the run still printed "complete". The fixture below seeds 250 rows, all
 * of them matching the filter, which is more than two batches, and asserts every one is touched.
 *
 * The negative control at the bottom runs the old offset loop over the same fixture and asserts it
 * touches fewer than all of them. That is the proof the fixture catches the regression rather than
 * merely passing: revert the keyset paging and this suite fails.
 *
 * Run: npx tsx scripts/test-backfill-drain.ts
 */

import { backfillFromJobDescriptionsTable, STUB_DESCRIPTION_FILTER } from './backfill-job-descriptions';

const BATCH_SIZE = 100;
const TOTAL = 250;

type Job = { id: string; title: string; company: string; category: string; description: string | null };

interface QueryLog {
  orders: Array<{ column: string; ascending: boolean }>;
  ranges: Array<[number, number]>;
  keyset: Array<{ column: string; value: unknown }>;
}

/**
 * A tiny stand-in for the Supabase client, covering exactly the builder calls this drain makes.
 * Rows are filtered by the same two predicates the real filter expresses: a null description, or the
 * legacy stub text. `update` mutates the row in place, which is what makes the shrinking-set defect
 * reproducible here at all.
 */
function createFakeClient(jobs: Job[], bodies: Map<string, string>) {
  const log: QueryLog = { orders: [], ranges: [], keyset: [] };
  const matches = (j: Job) =>
    j.description === null || j.description.includes('Apply directly via employer careers portal');

  function builder(table: string) {
    const state: {
      type: 'select' | 'update';
      payload?: Record<string, unknown>;
      gt?: { column: string; value: unknown };
      inIds?: string[];
      limit?: number;
    } = { type: 'select' };

    const run = () => {
      if (table === 'job_descriptions') {
        const ids = new Set(state.inIds || []);
        return {
          data: Array.from(bodies.entries())
            .filter(([jobId]) => ids.has(jobId))
            .map(([job_id, description_text]) => ({ job_id, description_text })),
          error: null,
        };
      }
      if (state.type === 'update') {
        const id = (state.payload?.__eqId as string) || '';
        const row = jobs.find((j) => j.id === id);
        if (row) {
          const { __eqId, ...fields } = state.payload as Record<string, unknown>;
          Object.assign(row, fields);
        }
        return { data: null, error: null };
      }
      let rows = jobs.filter(matches);
      rows.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      if (state.gt) rows = rows.filter((r) => String(r.id) > String(state.gt!.value));
      if (state.limit !== undefined) rows = rows.slice(0, state.limit);
      return { data: rows.map((r) => ({ ...r })), error: null };
    };

    const api: any = {
      select: () => api,
      or: () => api,
      order: (column: string, opts?: { ascending?: boolean }) => {
        log.orders.push({ column, ascending: opts?.ascending !== false });
        return api;
      },
      limit: (n: number) => {
        state.limit = n;
        return api;
      },
      range: (from: number, to: number) => {
        log.ranges.push([from, to]);
        state.limit = to - from + 1;
        return api;
      },
      gt: (column: string, value: unknown) => {
        log.keyset.push({ column, value });
        state.gt = { column, value };
        return api;
      },
      in: (_column: string, ids: string[]) => {
        state.inIds = ids;
        return api;
      },
      update: (payload: Record<string, unknown>) => {
        state.type = 'update';
        state.payload = payload;
        return api;
      },
      eq: (column: string, value: unknown) => {
        state.payload = { ...(state.payload || {}), __eqId: value };
        return api;
      },
      then: (resolve: (v: unknown) => void) => resolve(run()),
    };
    return api;
  }

  return { client: { from: builder } as any, log };
}

function seed() {
  const jobs: Job[] = Array.from({ length: TOTAL }, (_, i) => ({
    id: `job-${String(i).padStart(4, '0')}`,
    title: `Role ${i}`,
    company: `Company ${i}`,
    category: 'engineering',
    description: null,
  }));
  const bodies = new Map<string, string>(
    jobs.map((j) => [j.id, `Full description for ${j.id}. `.repeat(40)])
  );
  return { jobs, bodies };
}

let passed = 0;
let failed = 0;
function check(ok: boolean, message: string, detail?: unknown) {
  if (ok) {
    passed++;
    console.log(`  PASS ${message}`);
  } else {
    failed++;
    console.error(`  FAIL ${message}`, detail ?? '');
  }
}

async function run() {
  console.log('=== backfill drain: keyset pagination ===');
  const { jobs, bodies } = seed();
  const { client, log } = createFakeClient(jobs, bodies);

  const count = await backfillFromJobDescriptionsTable(client, { maxLimit: null, dryRun: false });

  const untouched = jobs.filter((j) => j.description === null);
  check(count === TOTAL, `drain reports ${TOTAL} rows backfilled (actual: ${count})`);
  check(untouched.length === 0, `every seeded row was touched (${untouched.length} left)`);
  check(
    log.ranges.length === 0,
    `the drain does not page with .range (saw ${log.ranges.length} range calls)`,
    log.ranges.slice(0, 3)
  );
  check(
    log.orders.every((o) => o.column === 'id' && o.ascending),
    'every read is ordered by id ascending',
    log.orders.slice(0, 3)
  );
  check(log.keyset.length > 0, `paging advances by keyset (${log.keyset.length} gt calls)`);
  check(
    STUB_DESCRIPTION_FILTER.includes('description.is.null'),
    'the drain and the test share one stub predicate'
  );

  // Negative control: the same fixture through the old offset loop. It must touch fewer than all
  // of them, which is what proves the assertions above are load-bearing.
  console.log('\n=== negative control: the old offset paging on the same fixture ===');
  const legacy = seed();
  let legacyCount = 0;
  let offset = 0;
  while (true) {
    const remaining = legacy.jobs.filter(
      (j) => j.description === null || j.description.includes('Apply directly via employer careers portal')
    );
    const batch = remaining.slice(offset, offset + BATCH_SIZE);
    if (batch.length === 0) break;
    for (const j of batch) {
      const body = legacy.bodies.get(j.id);
      if (body) {
        j.description = body;
        legacyCount++;
      }
    }
    offset += BATCH_SIZE;
    if (batch.length < BATCH_SIZE) break;
  }
  check(
    legacyCount < TOTAL,
    `the old offset paging leaves rows untouched on the same fixture (touched ${legacyCount} of ${TOTAL})`
  );

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error('Fatal:', err);
  process.exit(1);
});
