/**
 * The category fill: the TypeScript classifier is the only writer of `jobs.category`.
 *
 * Why this file exists: until 26 Dec 2026 the Python scraper also wrote that column, with its own eleven-slug
 * cascade and no `category_source`. 7.5% of active rows carried a category nobody could attribute to a rule set, 63%
 * of them the cascade's "engineering" fallthrough. The Python writer stopped; this pass fills what it leaves NULL.
 *
 * What these cells hold down:
 *  - a title that states a category gets one, and it is the classifier's answer, not a default;
 *  - a row with no title stays NULL rather than being handed "other" - an invented value where NULL is honest;
 *  - the pass is bounded, so it cannot become a table sweep inside an ingest.
 *
 * Offline only: no database, no network. The write half is driven with a fake client that records the statements.
 *
 * Run: npx tsx scripts/test-category-fill.ts
 */
import {
  CATEGORY_FILL_DEFAULT_LIMIT,
  CATEGORY_FILL_IDS_PER_STATEMENT,
  fillMissingCategories,
  planCategoryFill,
} from './utils/categoryFill';
import { detectCategory } from './utils/sanitizer';

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) {
    passed++;
    console.log(`PASS ${name}`);
  } else {
    failed++;
    console.log(`FAIL ${name}${detail === undefined ? '' : ` -> ${JSON.stringify(detail)}`}`);
  }
}

async function run() {
  // ---- 1. The plan is the classifier's answer, per row ------------------------------------------------
  const plan = planCategoryFill([
    { id: 'a', title: 'Senior Backend Engineer' },
    { id: 'b', title: 'Registered Nurse - ICU' },
    { id: 'c', title: 'Account Executive' },
  ]);
  check('every titled row is planned', plan.writes.length === 3, plan);
  check(
    'the planned value is detectCategory(title), not a default',
    plan.writes.every((w) => {
      const row = [{ id: 'a', title: 'Senior Backend Engineer' }, { id: 'b', title: 'Registered Nurse - ICU' }, { id: 'c', title: 'Account Executive' }].find((r) => r.id === w.id)!;
      return w.category === detectCategory(row.title, []);
    }),
    plan.writes
  );

  // ---- 2. A row with no title stays NULL ---------------------------------------------------------------
  const blank = planCategoryFill([{ id: 'x', title: null }, { id: 'y', title: '   ' }, { id: 'z', title: 'Data Analyst' }]);
  check('a blank title is not classified', blank.writes.length === 1 && blank.writes[0].id === 'z', blank);
  check('and it is counted as left null, not as a failure', blank.leftNull === 2, blank);
  check('a blank title never becomes "other"', !blank.writes.some((w) => w.id === 'x' || w.id === 'y'), blank.writes);

  // ---- 3. The pass is bounded --------------------------------------------------------------------------
  const fake = makeFakeClient([{ id: 'a', title: 'Senior Backend Engineer' }]);
  await fillMissingCategories(fake.client, { limit: 5 });
  check('the read is limited to the requested page', fake.log.limit === 5, fake.log);
  check('a smaller page than the default is honoured', (fake.log.limit ?? 0) < CATEGORY_FILL_DEFAULT_LIMIT, fake.log);
  check(
    'the frame is both populations: no category, or a category with no provenance',
    fake.log.frame === 'category.is.null,category_source.is.null',
    fake.log.frame
  );
  await fillMissingCategories(fake.client, { limit: 100000 });
  check('a huge limit is capped, so one run cannot sweep the table', fake.log.limit === 2000, fake.log);

  // ---- 4. The write carries its provenance and cannot clobber -------------------------------------------
  const w = makeFakeClient([{ id: 'a', title: 'Senior Backend Engineer' }]);
  const out = await fillMissingCategories(w.client, { limit: 10 });
  check('the fill writes category_source rules', w.log.updates[0]?.category_source === 'rules', w.log.updates[0]);
  check('the update guard is the same predicate as the read', w.log.updateFrame === w.log.frame && w.log.updateGuard === null, w.log);
  check('the update asks for the rows it changed, so an empty update is not a fill', w.log.selects === 1, w.log);
  check('the result reports what it filled', out.filled === 1 && out.scanned === 1, out);
  check('and the per-category tally is recorded', typeof out.byCategory[out.writes[0].category] === 'number', out.byCategory);

  // A row the guard refuses (classified between the read and the write) is counted as unchanged, not as filled.
  const refused = makeFakeClient([{ id: 'a', title: 'Senior Backend Engineer' }], { updatedRows: 0 });
  const refusedOut = await fillMissingCategories(refused.client, { limit: 10 });
  check('a row the guard refuses is not counted as filled', refusedOut.filled === 0 && refusedOut.unchanged === 1, refusedOut);

  // ---- 4b. Grouped writes: a batch is a handful of statements, not one per row --------------------------
  //
  // Measured 26 Dec 2026 (run 51940054330): 1,000 rows cost 299 seconds in the per-row loop, 0.30 s each, and every
  // one of those was a round trip. These cells hold the shape that removes it.
  const many = Array.from({ length: 450 }, (_, i) => ({ id: `id-${i}`, title: i % 2 ? 'Senior Backend Engineer' : 'Registered Nurse - ICU' }));
  const grouped = makeFakeClient(many, { updatedRows: 1 });
  const groupedOut = await fillMissingCategories(grouped.client, { limit: 1000 });
  const categories = new Set(planCategoryFill(many).writes.map((w) => w.category));
  check(
    'a 450-row batch is a handful of statements, not one per row',
    // Eight is a bound on the shape, not on the constant: 450 rows over two categories must not cost more than eight
    // statements whatever the chunk size is set to, and a per-row loop costs 450.
    grouped.log.statements.length <= 8 && grouped.log.statements.length >= categories.size,
    { statements: grouped.log.statements.length, categories: categories.size, rows: 450 }
  );
  check(
    'no statement carries more ids than the url budget allows',
    grouped.log.statements.every((n) => n <= CATEGORY_FILL_IDS_PER_STATEMENT),
    grouped.log.statements
  );
  check('every planned row is still carried by exactly one statement', grouped.log.statements.reduce((a, b) => a + b, 0) === 450, grouped.log.statements);
  check('the write still carries the guard on every statement', grouped.log.updateFrame === grouped.log.frame, grouped.log);

  // ---- 5. A dry run reads and plans but writes nothing --------------------------------------------------
  const dry = makeFakeClient([{ id: 'a', title: 'Senior Backend Engineer' }]);
  const dryOut = await fillMissingCategories(dry.client, { limit: 10, dryRun: true });
  check('a dry run writes nothing', dry.log.updates.length === 0 && dryOut.filled === 0, dry.log);
  check('but it still reports what it would have written', dryOut.writes.length === 1, dryOut);

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

function makeFakeClient(rows: Array<{ id: string; title: string | null }>, opts: { updatedRows?: number } = {}) {
  const log: {
    limit: number | null;
    updates: any[];
    guards: string[];
    frame: string | null;
    updateFrame: string | null;
    updateGuard: string | null;
    selects: number;
    /** Rows carried by each write statement, in order. The grouped-write cells read this. */
    statements: number[];
  } = { limit: null, updates: [], guards: [], frame: null, updateFrame: null, updateGuard: null, selects: 0, statements: [] };
  const client = {
    from() {
      const q: any = {
        select: () => q,
        is: (col: string) => {
          log.guards.push(col);
          return q;
        },
        or: (expr: string) => {
          if (log.updates.length === 0) log.frame = expr;
          else log.updateFrame = expr;
          return q;
        },
        eq: () => q,
        not: () => q,
        in: () => q,
        order: () => q,
        limit: (n: number) => {
          log.limit = n;
          return Promise.resolve({ data: rows, error: null });
        },
        update: (payload: any) => {
          log.updates.push(payload);
          const u: any = {
            eq: () => u,
            // The guard pin asserts on the frame the update carries. If the code under test goes back to `.is(...)`
            // on this chain, this cell must fail with a named check rather than a TypeError from the stub.
            is: (col: string) => {
              log.guards.push(col);
              log.updateGuard = col;
              return u;
            },
            or: (expr: string) => {
              log.updateFrame = expr;
              return u;
            },
            in: (_col: string, ids: string[]) => {
              log.statements.push(ids.length);
              return u;
            },
            select: () => {
              log.selects++;
              const count = opts.updatedRows ?? 1;
              return Promise.resolve({ data: Array.from({ length: count }, (_, i) => ({ id: `r${i}` })), error: null });
            },
          };
          return u;
        },
      };
      return q;
    },
  };
  return { client, log };
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
