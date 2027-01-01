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
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  CATEGORY_FILL_DEFAULT_LIMIT,
  CATEGORY_FILL_IDS_PER_STATEMENT,
  CATEGORY_FILL_RUN_LIMIT,
  CATEGORY_FILL_HEAD_ROWS,
  CATEGORY_FILL_MAX_SLICES_PER_FIRE,
  CATEGORY_FILL_PAGE,
  CATEGORY_FILL_SLICES,
  CATEGORY_FILL_SLICES_PER_FIRE,
  CATEGORY_FILL_SLOT_MS,
  CATEGORY_FILL_TAIL_SHARE,
  categoryFillReach,
  categoryFillSlices,
  fillCategoriesForRun,
  fillMissingCategories,
  planCategoryFill,
} from './utils/categoryFill';
import { CATEGORY_MODEL_VERSION, detectCategory } from './utils/sanitizer';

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
  check('the frame is one population: rows with no category', fake.log.frame === 'category.is.null', fake.log.frame);
  await fillMissingCategories(fake.client, { limit: 100000 });
  // 29 Dec 2026: the observable moved when the read started paging. The budget is still capped at 2000, but no single
  // request may ask for more than the gateway returns - measured: `limit=2000` answers 1000 rows and HTTP 200 - so the
  // page is the cap and the budget is spent across pages. The property the cell holds is unchanged: one run cannot
  // sweep the table. The cell below proves the budget still stops the paging.
  check(
    'a huge limit asks for the gateway cap, not for more than it will answer',
    fake.log.limit === CATEGORY_FILL_PAGE && CATEGORY_FILL_PAGE === 1000,
    fake.log
  );
  const wide = makeFakeClient(
    Array.from({ length: 2500 }, (_, i) => ({
      id: `w${String(i).padStart(4, '0')}`,
      title: 'Data Analyst',
      created_at: new Date(Date.UTC(2026, 11, 1, 0, 0, i)).toISOString(),
    }))
  );
  const wideOut = await fillMissingCategories(wide.client, { limit: 100000 });
  check(
    'and the 2000 budget still stops it: two pages of 1000, then done',
    wide.log.pages === 2 && wideOut.scanned === 2000,
    { pages: wide.log.pages, scanned: wideOut.scanned }
  );

  // ---- 4. The write carries its provenance and cannot clobber -------------------------------------------
  const w = makeFakeClient([{ id: 'a', title: 'Senior Backend Engineer' }]);
  const out = await fillMissingCategories(w.client, { limit: 10 });
  check('the fill writes category_source rules', w.log.updates[0]?.category_source === 'rules', w.log.updates[0]);
  check('the update guard is the same predicate as the read', w.log.updateFrame !== null && w.log.updateFrame === w.log.frame, w.log);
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

  // ---- 6. The rows a Python fire inserted are classified inside that run -------------------------------
  //
  // 28 Dec 2026. `384c1e7a4f` took `category` away from the Python writer and nothing took its place on that path, so
  // every row the Python fetchers insert lands with the column null. Measured at the time: 1,130 active jobs, all
  // created since that commit, and the repair pass could not reach them because it reads the OLDEST nulls first.
  //
  // The fixture below is the shape the Python writer produces: no category, no provenance, created during the run.
  const PYTHON_ROW = { id: 'p1', title: 'Warehouse Associate', category: null, category_source: null, created_at: '2026-12-28T12:04:00Z' };
  const RUN_SINCE = '2026-12-28T11:50:00Z';
  const runFill = makeFakeClient([PYTHON_ROW]);
  const runOut = await fillCategoriesForRun(runFill.client, { since: RUN_SINCE });
  check('a row the Python fetcher inserted gets a category in the same run', runOut.filled === 1, runOut);
  check(
    'and the value is the TypeScript classifier answer for its title',
    runFill.log.updates[0]?.category === detectCategory(PYTHON_ROW.title, []),
    runFill.log.updates[0]
  );
  check('the write carries provenance, so the row is attributable', runFill.log.updates[0]?.category_source === 'rules', runFill.log.updates[0]);
  // The cell above passed for months while the row still had no rules version, which is the whole reason this one
  // exists (1 Jan 2027): a category and a source without the version say nothing about WHICH rules chose the value,
  // so a later rewrite cannot tell a row classified by the current rules from one classified by an older set. The
  // Python lane classifies through this function, so this cell is the Python path's provenance, not a copy of the
  // TypeScript one.
  check(
    'and the rules version travels with it, so the row can be audited later',
    runFill.log.updates[0]?.category_model_version === CATEGORY_MODEL_VERSION,
    { got: runFill.log.updates[0]?.category_model_version, want: CATEGORY_MODEL_VERSION }
  );
  check(
    'the read is scoped to the run by created_at, not to the bottom of the table',
    runFill.log.gte?.[0] === 'created_at' && runFill.log.gte?.[1] === RUN_SINCE,
    runFill.log.gte
  );
  // The budget is still the run fill's own 5000; the page is the gateway cap. Both are asserted so a future change to
  // either is visible here rather than as a silent truncation in production.
  check(
    'the run fill reads at the gateway cap under its own budget',
    runFill.log.limit === CATEGORY_FILL_PAGE && CATEGORY_FILL_RUN_LIMIT === 5000,
    { limit: runFill.log.limit, runLimit: CATEGORY_FILL_RUN_LIMIT }
  );
  check('the run fill keeps the same write guard as the repair pass', runFill.log.updateFrame === runFill.log.frame, runFill.log);

  // A run that wrote more than one pass covers says so rather than reporting a clean fill.
  const flooded = makeFakeClient(Array.from({ length: CATEGORY_FILL_RUN_LIMIT }, (_, i) => ({ id: `f-${i}`, title: 'Data Analyst' })));
  const floodedOut = await fillCategoriesForRun(flooded.client, { since: RUN_SINCE });
  check('hitting the cap is reported as truncated, not hidden', floodedOut.truncated === true, floodedOut.truncated);

  // An unreadable instant is an error, never a silent sweep of the whole table.
  let refusedSince = false;
  try {
    await fillCategoriesForRun(makeFakeClient([]).client, { since: 'not-a-date' });
  } catch {
    refusedSince = true;
  }
  check('the fill refuses to run without a readable since', refusedSince);

  // ---- 6b. The ordering, which was the actual defect --------------------------------------------------
  //
  // 28 Dec 2026, measured: 1,130 active rows with `category` NULL and 119,756 with a value and no provenance. The
  // repair pass reads the OLDEST unclassified rows, so a row written today queued behind all 119,756 and would have
  // been classified in about ten days. Capacity was never the problem - 1,000 rows a run over twelve fires is 12,000
  // a day - so these cells assert the scope that makes the run fill independent of the backlog, not a bigger number.
  const mixed = makeFakeClient([
    { id: 'legacy', title: 'Senior Backend Engineer' },
    { id: 'today', title: 'Registered Nurse - ICU' },
  ]);
  await fillCategoriesForRun(mixed.client, { since: RUN_SINCE });
  check(
    'the run fill reads from the run start, so no legacy row can be in its page',
    mixed.log.gte?.[0] === 'created_at' && mixed.log.gte?.[1] === RUN_SINCE,
    mixed.log.gte
  );
  const repairOnly = makeFakeClient([{ id: 'legacy', title: 'Senior Backend Engineer' }]);
  await fillMissingCategories(repairOnly.client, { limit: 10 });
  check(
    'the repair pass is unscoped, so it stays the safety net and not the mechanism',
    repairOnly.log.gte === null,
    repairOnly.log.gte
  );

  // ---- 6c. Which end the repair pass reads from (29 Dec 2026) -----------------------------------------
  //
  // The repair pass read oldest-first while a legacy backlog existed. Measured on production 28 Dec: the queue is now
  // the rows the Python lane inserts, which are the newest in the table, so oldest-first walked the whole filled corpus
  // to reach them - `EXPLAIN ANALYZE` ascending did not finish inside a 60-second timeout, planning 95,929 rows for
  // 1,000, while the same statement descending took 827 ms at a 20.3% hit rate. Three of five consecutive ingest runs
  // failed on that walk (#405, #407, #408).
  //
  // This cell asserts which row got classified, not which order was asked for: an assertion on the argument would pass
  // a query that is ordered and still wrong. The fake answers in the order it is asked for, the way the database does,
  // so an ascending read classifies `old` here and fails.
  const queue = makeFakeClient([
    { id: 'old', title: 'Senior Backend Engineer', created_at: '2026-12-01T00:00:00.000Z' },
    { id: 'recent', title: 'Senior Backend Engineer', created_at: '2026-12-28T14:30:02.000Z' },
  ]);
  await fillMissingCategories(queue.client, { limit: 1 });
  check(
    'the repair pass classifies the newest unclassified row first, not the oldest',
    queue.log.writtenIds.join(',') === 'recent',
    `limit 1 over [old, recent] classified ${queue.log.writtenIds.join(',') || 'nothing'}`
  );

  // ---- 6d. What one request may READ, not what it may return (31 Dec 2026) -----------------------------
  //
  // Production: the repair read was still running at 119 s and 141 s, and one was given up on after about 175 s. The
  // queue had thinned out, so a 1,000-row page never filled and the walk went to the end of the table. `limit` was
  // right the whole time, so a cell on the limit passes. These count the rows each request walks: `makeTable` below
  // applies the filters, and charges a request for every row in the range its created_at or id bounds cut.
  const TABLE_ROWS = 40_000;
  const START = Date.UTC(2026, 8, 1);
  const uuidAt = (i: number) => `${((i * 2654435761) % 2 ** 32).toString(16).padStart(8, '0')}-0000-4000-8000-${i.toString(16).padStart(12, '0')}`;
  const sparse = (unclassified: Set<number>) =>
    Array.from({ length: TABLE_ROWS }, (_, i) => ({
      id: uuidAt(i),
      title: 'Data Analyst',
      created_at: new Date(START + i * 1000).toISOString(),
      category: unclassified.has(i) ? null : 'data',
      category_source: unclassified.has(i) ? null : 'rules',
    }));
  // Slices are even only in expectation, so the bound is the head, or twice an average slice, whichever is larger.
  const READ_BOUND = Math.max(CATEGORY_FILL_HEAD_ROWS, (2 * TABLE_ROWS) / CATEGORY_FILL_SLICES);

  const thin = makeTable(sparse(new Set([TABLE_ROWS - 1, 7])));
  await fillMissingCategories(thin.client, { now: 0 });
  // Was: "a nearly empty queue does not make any one request walk the table", bounded by the head or twice an
  // average slice. 1 Jan 2027: the read is one keyset walk over idx_jobs_category_fill_queue, so the bound is no
  // longer a slice of the table - it is the queue itself. Two rows need a category, so the walk reads two.
  check(
    `one fire reads the queue once, not once per slice (was: "a nearly empty queue does not make any one request walk the table", bounded by ${READ_BOUND} rows; 1 Jan 2027 the read became one keyset walk over idx_jobs_category_fill_queue, so the bound that matters is the index's, which this fake has no way to model - what it can show is one request, returning only the rows that need a category)`,
    thin.walked.length === 1 && thin.written.size === 2,
    { requests: thin.walked.length, written: thin.written.size, table: TABLE_ROWS }
  );
  check('and the newest unclassified row is still filled on that fire', thin.written.has(uuidAt(TABLE_ROWS - 1)), [...thin.written]);

  // The bound must not be bought by never looking at old rows. Every row has to be reached within one rotation.
  const oldRows = [0, 7, 1234, 19_999, 30_000];
  const rotated = makeTable(sparse(new Set(oldRows)));
  const cycle = CATEGORY_FILL_SLICES / CATEGORY_FILL_SLICES_PER_FIRE;
  for (let fire = 0; fire < cycle; fire++) await fillMissingCategories(rotated.client, { now: Date.UTC(2026, 11, 31) + fire * CATEGORY_FILL_SLOT_MS });
  check('every old unclassified row is filled within one rotation', oldRows.every((i) => rotated.written.has(uuidAt(i))), rotated.written.size);
  check('and a row that was already classified is never written', rotated.written.size === oldRows.length, rotated.written.size);
  const allSlices = Array.from({ length: cycle }, (_, f) => categoryFillSlices(f * CATEGORY_FILL_SLOT_MS)).flat();
  check(
    'the slices of one rotation meet end to end, from the first id to the last',
    allSlices.length === CATEGORY_FILL_SLICES &&
      allSlices[0].from.startsWith('00000000-') &&
      allSlices.every((slice, i) => slice.to === (allSlices[i + 1]?.from ?? null)),
    allSlices.length
  );

  // A row that sits in both the newest rows and this fire's slices is one row.
  const both = makeTable(sparse(new Set(Array.from({ length: 900 }, (_, i) => TABLE_ROWS - 1 - i))));
  const bothOut = await fillMissingCategories(both.client, { now: 0 });
  check('a row that sits in both the head and a slice is counted once', bothOut.scanned === 900 && bothOut.filled === 900, bothOut.scanned);

  // Was: "a failed slice is still an error", when a fire made one request per slice and a slice could fail alone
  // while the rows already read were still written. 1 Jan 2027: there are no slices - the read is one keyset walk -
  // so the failure left to pin is that read failing. It is still reported as a fill error, and with the only read
  // failed there is nothing to write, which is the part of the old promise that cannot survive one read.
  const broken = makeTable(sparse(new Set([TABLE_ROWS - 1])), { failReads: true });
  let brokenError = '';
  await fillMissingCategories(broken.client, { now: 0 }).catch((err) => (brokenError = String(err.message)));
  check('a failing read is still an error, and is still reported as one', brokenError.startsWith('category fill read failed: '), brokenError);
  check(
    'and nothing is written when the only read fails (was: the rows already read were written first, when eight slice reads could fail one at a time)',
    broken.written.size === 0,
    [...broken.written]
  );

  // ---- 6e. The tail runs on every fire, whatever the head holds (1 Jan 2027) ---------------------------
  //
  // The tail used to run only while the head had left room in the budget, and it is the only read that sees a row older
  // than the newest CATEGORY_FILL_HEAD_ROWS. Production: 231 amazon_jobs rows sat unstamped. These cells say which rows
  // were filled, slice by slice, because "the tail made a request" would pass a tail that reaches one slice of eight.
  const NOW = 0;
  const HEAD_FROM = TABLE_ROWS - CATEGORY_FILL_HEAD_ROWS;
  const slicesNow = categoryFillSlices(NOW);
  const sliceOf = (id: string, slices = slicesNow) => slices.findIndex((s) => id >= s.from && (!s.to || id < s.to));
  const oldIn = (slice: number) => Array.from({ length: HEAD_FROM }, (_, i) => i).filter((i) => sliceOf(uuidAt(i)) === slice);
  const slicesFilled = (written: Set<string>) =>
    new Set([...written].filter((id) => parseInt(id.slice(-12), 16) < HEAD_FROM).map((id) => sliceOf(id)).filter((n) => n >= 0)).size;

  // The head returns a full limit: 2,000 of the newest rows are unclassified and the budget is 1,000.
  const oneOldPerSlice = slicesNow.map((_, n) => oldIn(n)[0]);
  const newest = (n: number) => Array.from({ length: n }, (_, i) => TABLE_ROWS - 1 - i);
  // Was: "a head that returns a full limit does not stop the tail: every slice of the fire is filled" (1 Jan 2027),
  // which was a promise about a read made of a head and eight slices, where a full head could starve the tail. There
  // is no head and no tail now - one keyset walk, newest first, bounded by the limit - so the promise this cell makes
  // is the one that replaced it: the newest rows take the limit, and the oldest rows are reached on a later fire, in
  // as many fires as the queue needs at that limit.
  const fullHead = makeTable(sparse(new Set([...newest(2000), ...oneOldPerSlice])));
  const fullHeadOut = await fillMissingCategories(fullHead.client, { limit: 1000, now: NOW });
  const fullHeadSecond = await fillMissingCategories(fullHead.client, { limit: 1000, now: NOW });
  const fullHeadThird = await fillMissingCategories(fullHead.client, { limit: 1000, now: NOW });
  check(
    'a limit filled by the newest rows serves them first and reaches the oldest rows in the fires that follow',
    fullHeadOut.filled === 1000 && fullHeadSecond.filled === 1000 &&
      fullHeadThird.filled === oneOldPerSlice.length && fullHead.written.has(uuidAt(TABLE_ROWS - 1)),
    { first: fullHeadOut.filled, second: fullHeadSecond.filled, third: fullHeadThird.filled }
  );

  // The head is empty and the old rows are dense: every one of them is unclassified, so one slice holds more than its
  // share. The first slices must not spend the budget of the last ones.
  const everyOld = Array.from({ length: HEAD_FROM }, (_, i) => i);
  const emptyHead = makeTable(sparse(new Set(everyOld)));
  const emptyHeadOut = await fillMissingCategories(emptyHead.client, { limit: 200, now: NOW });
  // Was: "an empty head leaves the tail the whole budget, and it still reaches every slice of the fire" (1 Jan 2027).
  // With one read there is no share to hand over: the walk simply returns the limit from the queue, newest first.
  check(
    'with nothing newer waiting, one fire fills its whole limit from the queue',
    emptyHeadOut.filled === 200 && emptyHead.written.size === 200,
    `${emptyHeadOut.filled} filled`
  );

  // Both full: the split itself, and the budget is still the budget.
  // Was: "when both are full the tail has its share and the head has the rest" (1 Jan 2027), a cell about splitting
  // one budget between two reads. There is no split to make now, and a cell that asserted one would be testing
  // nothing, so this one states the shape that replaced it: the newest rows take the limit and the older queue waits.
  const bothFull = makeTable(sparse(new Set([...newest(2000), ...everyOld])));
  const bothFullOut = await fillMissingCategories(bothFull.client, { limit: 1000, now: NOW });
  const oldFilled = [...bothFull.written].filter((id) => parseInt(id.slice(-12), 16) < HEAD_FROM).length;
  check(
    'there is no head and tail to split: one fire spends its limit on the newest rows and leaves the older queue whole',
    oldFilled === 0 && bothFullOut.filled === 1000,
    { oldFilled, filled: bothFullOut.filled }
  );

  // The head never empties for a whole rotation (5,000 waiting, 100 a fire), and every old row is still reached.
  // Was: "a head that is full on every fire of a rotation does not hide one old row" (1 Jan 2027), which pinned the
  // rotation itself: eight slices of 256, so 64 hours before the same group came round. The walk reaches the queue in
  // order instead, so the fires it takes are the queue divided by the limit - here 5,000 waiting rows at 100 a fire,
  // and the old rows on the fire after that. No row can be hidden by the queue in front of it; it is only deferred.
  const busy = makeTable(sparse(new Set([...newest(CATEGORY_FILL_HEAD_ROWS), ...oldRows])));
  let firstFire = 0;
  let lastFire = 0;
  const firesToDrain = Math.ceil(CATEGORY_FILL_HEAD_ROWS / 100) + 1;
  for (let fire = 0; fire < firesToDrain; fire++) {
    const out = await fillMissingCategories(busy.client, { limit: 100, now: Date.UTC(2026, 11, 31) + fire * CATEGORY_FILL_SLOT_MS });
    if (fire === 0) firstFire = out.scanned;
    if (fire === firesToDrain - 1) lastFire = out.scanned;
  }
  check(
    'a queue in front of an old row defers it by the queue divided by the limit, and never hides it',
    firstFire === 100 && lastFire === oldRows.length && oldRows.every((i) => busy.written.has(uuidAt(i))),
    { firstFire, lastFire, reached: oldRows.filter((i) => busy.written.has(uuidAt(i))).length, of: oldRows.length, firesToDrain }
  );

  // ---- 6f. A fire reads no slices at all: the queue is one walk (1 Jan 2027) ------------------------------
  //
  // Production: 756 rows waiting in 745,000. Eight slices found about 24 of them, so the tail used a twentieth of its
  // budget and the queue took a whole rotation; the reach that followed read up to 32 slices to fill the budget, which
  // cleared a short queue in 16 hours. Both were still the queue divided by a rotation. With the queue indexed the walk
  // returns the budget every fire, so the budget alone sets the pace at both ends and no slice is read at all.
  // Nothing waits in the head here, so `limit` is the tail's budget: 500, what it has in production while the head is full.
  const TAIL_BUDGET = CATEGORY_FILL_DEFAULT_LIMIT * CATEGORY_FILL_TAIL_SHARE;
  const waiting = (n: number) => new Set(Array.from({ length: n }, (_, k) => Math.floor((k * HEAD_FROM) / n)));
  const firesToClear = async (n: number) => {
    const t = makeTable(sparse(waiting(n)));
    let fires = 0;
    while (t.written.size < n && fires < 200) await fillMissingCategories(t.client, { limit: TAIL_BUDGET, now: fires++ * CATEGORY_FILL_SLOT_MS });
    return fires;
  };
  const SHORT = 756;
  const LONG = 20_000;
  const [shortFires, longFires] = [await firesToClear(SHORT), await firesToClear(LONG)];
  // Was: "a short queue, 756 rows, clears in 8 fires" (1 Jan 2027), which was the reach divided by the slices per fire -
  // the rotation again, one step removed. The walk has no rotation: 756 rows at 500 a fire is two fires, and the cell
  // says the number the queue and the limit give rather than the number a slice count gave.
  check('a short queue, 756 rows, clears in 2 fires: the limit sets the pace, not the slices', shortFires === Math.ceil(SHORT / TAIL_BUDGET), shortFires);
  // Was: "a long queue, 20,000 rows, takes 48: the budget sets its pace, not the slices" (1 Jan 2027), where 40 fires of
  // budget were followed by the 8 it took a short queue to finish through the slices. Nothing is left over now: 40 fires.
  check('a long queue, 20,000 rows, takes 40: one read of the budget a fire', longFires === Math.ceil(LONG / TAIL_BUDGET), longFires);

  // What the fire reads from the slices, at each end and in between. `walked` is rows examined, `returned` rows taken.
  const tailReads = async (n: number) => {
    const t = makeTable(sparse(waiting(n)));
    await fillMissingCategories(t.client, { limit: TAIL_BUDGET, now: NOW });
    // `sliceReads` counts only the id-ordered reads, which were the slices: with the queue indexed the fire makes none.
    // `reads` is every request the fire made, and `written` is what it filled from them.
    const sum = (key: 'walked' | 'returned') => t.sliceReads.reduce((total, read) => total + read[key], 0);
    return { slices: t.sliceReads.length, reads: t.walked.length, written: t.written.size, returned: sum('returned'), walked: t.walked.reduce((a, b) => a + b, 0) };
  };
  const [shortReads, middleReads, longReads] = [await tailReads(SHORT), await tailReads(8_000), await tailReads(LONG)];
  // Was: "a short queue is read to the most slices a fire may read" (1 Jan 2027), the reach filling its budget over 32
  // slices. There are no slice reads to count now, so the cell says that: the fire returns its budget from one walk, and
  // the fake records no id-ordered read at all.
  check(
    'a short queue is read in one walk, and not one slice of it',
    shortReads.slices === 0 && shortReads.reads === 1 && shortReads.written === TAIL_BUDGET,
    shortReads
  );
  // Was: "a long queue fills the budget inside the slices whose turn it is, and nothing further is read" (1 Jan 2027),
  // which pinned the eight slices of the fire's own turn. The walk fills the budget in one read, and reads no slice.
  check(
    'a long queue fills the budget in one read, and reads no slice to do it',
    longReads.slices === 0 && longReads.reads === 1 && longReads.written === TAIL_BUDGET,
    longReads
  );
  // Was: "and it examines no more rows than it takes to find that many" (1 Jan 2027), a tenth over the budget divided by
  // the share of the table that was waiting - the slices' arithmetic, where each slice read a fixed range and filtered
  // inside it. The walk reads down `created_at`, so it crosses the rows newer than the queue once and then the rows it
  // needs, and it stops when the budget is full. This fake has no index and charges every row it looks at; the index in
  // production is what makes the second term the budget itself, so the cell states the shape the fake can see.
  const aheadOfQueue = TABLE_ROWS - HEAD_FROM;
  const crossedToFill = Math.ceil(TAIL_BUDGET / (LONG / HEAD_FROM));
  check(
    'and it examines the rows ahead of the queue once, then only what it needs to fill the budget',
    longReads.walked <= aheadOfQueue + crossedToFill + 2 && longReads.written === TAIL_BUDGET,
    { ...longReads, bound: aheadOfQueue + crossedToFill + 2 }
  );
  // Was: "in between, the fire stops at the slice that fills the budget" (1 Jan 2027), which bounded the reach between
  // eight and 32 slices. There is nothing between: a queue of 8,000 in 745,000 fills the budget from the walk alone.
  check(
    'in between, the queue is one read too, and still fills the budget',
    middleReads.slices === 0 && middleReads.reads === 1 && middleReads.written === TAIL_BUDGET,
    middleReads
  );

  // Reading further must not delay a slice's own turn, and must not read the next fire's slices two hours early.
  const firesPerPass = CATEGORY_FILL_SLICES / CATEGORY_FILL_MAX_SLICES_PER_FIRE;
  check(
    'every fire of a rotation reads the slices whose turn it is first',
    Array.from({ length: cycle }, (_, f) => f * CATEGORY_FILL_SLOT_MS).every(
      (at) => JSON.stringify(categoryFillReach(at).slice(0, CATEGORY_FILL_SLICES_PER_FIRE)) === JSON.stringify(categoryFillSlices(at))
    )
  );
  const passFrom = (slot: number) => Array.from({ length: firesPerPass }, (_, f) => categoryFillReach((slot + f) * CATEGORY_FILL_SLOT_MS)).flat();
  check(
    'eight fires in a row can read all 256 slices once each, from any slot',
    Array.from({ length: cycle }, (_, slot) => passFrom(slot)).every(
      (pass) => pass.length === CATEGORY_FILL_SLICES && new Set(pass.map((s) => s.from)).size === CATEGORY_FILL_SLICES
    )
  );

  // Page two has to start at the cursor. Stated only inside an `or`, the cursor is a filter and not a position.
  const paged = makeTable(sparse(new Set(Array.from({ length: 3000 }, (_, i) => i))));
  await fillCategoriesForRun(paged.client, { since: new Date(START).toISOString(), limit: 3000 });
  check('a later page starts at the cursor, not back at the top', Math.max(...paged.walked) <= CATEGORY_FILL_PAGE + 1, paged.walked);

  // ---- 6g. A row that has a category keeps it (1 Jan 2027) ----------------------------------------------
  //
  // The read used to take `category_source IS NULL` as well, so a row with a category and no stamp was re-derived from
  // its title: 118,626 rows, about 25% of which would have changed category. Each title below classifies to something
  // other than the value stored, so a row that is re-derived is a row that visibly changes.
  const UNSTAMPED = [3, 11_111, 25_000, TABLE_ROWS - 2];
  const EMPTY = [5, 11_112, 25_001, TABLE_ROWS - 1];
  const mixedRows = () =>
    sparse(new Set(EMPTY)).map((row, i) => (UNSTAMPED.includes(i) ? { ...row, category: 'legal', category_source: null } : row));
  const isUntouched = (t: ReturnType<typeof makeTable>) =>
    UNSTAMPED.every((i) => t.row(uuidAt(i)).category === 'legal' && t.row(uuidAt(i)).category_source === null);
  check('the fixture would show a re-derived row', detectCategory('Data Analyst', []) !== 'legal');

  // Was: one fire read the head and eight slices, so a whole rotation was what put every row in front of the read. One
  // walk reads the whole queue up to the limit, so a fire or two is enough; the rotation is kept as the loop bound it
  // always was, and the cell asserts what is read, not how many fires it took.
  const kept = makeTable(mixedRows());
  const readIds = new Set<string>();
  for (let fire = 0; fire < cycle; fire++) {
    const out = await fillMissingCategories(kept.client, { now: fire * CATEGORY_FILL_SLOT_MS });
    out.writes.forEach((write) => readIds.add(write.id));
  }
  check(
    'over a whole rotation the repair reads the rows with no category, and no others',
    [...readIds].sort().join() === EMPTY.map(uuidAt).sort().join(),
    { read: readIds.size, empty: EMPTY.length, unstampedRead: UNSTAMPED.filter((i) => readIds.has(uuidAt(i))) }
  );
  check('a row with a category and no source stamp is left exactly as it was', isUntouched(kept), UNSTAMPED.map((i) => kept.row(uuidAt(i)).category));
  check('and every row with no category is filled, by the head or by its slice', EMPTY.every((i) => kept.written.has(uuidAt(i))), kept.written.size);

  const keptByRun = makeTable(mixedRows());
  await fillCategoriesForRun(keptByRun.client, { since: new Date(START).toISOString() });
  check(
    'the run fill leaves those rows alone too, and fills the empty ones',
    isUntouched(keptByRun) && EMPTY.every((i) => keptByRun.written.has(uuidAt(i))) && keptByRun.written.size === EMPTY.length,
    keptByRun.written.size
  );

  // The write holds the same line: another writer can set a category after the read and leave it unstamped.
  const raced = makeTable(sparse(new Set([TABLE_ROWS - 1])), {
    beforeWrite: (rows) => rows.forEach((row) => row.id === uuidAt(TABLE_ROWS - 1) && (row.category = 'legal')),
  });
  const racedOut = await fillMissingCategories(raced.client, { now: 0 });
  check(
    'a category that lands between the read and the write is not overwritten',
    raced.row(uuidAt(TABLE_ROWS - 1)).category === 'legal' && racedOut.filled === 0 && racedOut.unchanged === 1,
    { category: raced.row(uuidAt(TABLE_ROWS - 1)).category, filled: racedOut.filled, unchanged: racedOut.unchanged }
  );

  // ---- 7. The Python workflow runs it, in the same run ------------------------------------------------
  //
  // The script is only half of it: if no step calls it, the rows are exactly as unclassified as they are today. This
  // cell fails until the workflow change lands, on purpose - the two halves ship together.
  const pythonWorkflow = readFileSync(join('.github', 'workflows', 'python-ingest.yml'), 'utf8');
  check(
    'the Python ingest workflow classifies the rows its own run inserted',
    pythonWorkflow.includes('scripts/classify-run-rows.ts'),
    'no step in python-ingest.yml runs scripts/classify-run-rows.ts'
  );

  // A step that names the script is not a step that can run it. On 28 Dec 2026 run 241 (52295386764) was red on this
  // job after 45 seconds with both cohorts green: the job had no `env:` at all, so `scripts/classify-run-rows.ts` hit
  // its own guard - "no Supabase credentials in the environment" - and exited 1 before it read a row. The cell above
  // passed throughout, because it looks for the script's name and not for what the script needs. These two look for
  // the thing itself: the keys, on THIS job, and a window a repair dispatch can name.
  //
  // Sliced out of the file rather than grepped whole: a credential block on any other job would satisfy a whole-file
  // search, and the defect being guarded is precisely a credential block that belongs to a different job.
  const classifyJob = pythonWorkflow.slice(pythonWorkflow.indexOf('\n  classify:') + 1).split(/\n  [a-z]+:/)[0];
  check(
    'the classify job carries the credentials its script exits without',
    classifyJob.includes('NEXT_PUBLIC_SUPABASE_URL') && classifyJob.includes('SUPABASE_SERVICE_ROLE_KEY'),
    'the classify job has no env block naming NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY; the script exits 1 without them'
  );
  // 29 Dec 2026: this used to pin `inputs.classify_since || github.run_started_at`. `github.run_started_at` is not a
  // value the github context carries - it rendered as the empty string, the script refused its own empty `--since`, and
  // the job failed on every dispatch that did not name a window by hand (runs 250 and 251). The old assertion passed
  // the whole time, because it pinned the shape of a broken default rather than the fact that the default is real.
  // So it now pins the captured instant AND that the fallback is not a github context property.
  const capturedInstant = /id: run_start\b[\s\S]{0,400}?run: echo "now=\$\(date -u \+%Y-%m-%dT%H:%M:%SZ\)" \|\| true/.test(pythonWorkflow)
    || /run: echo "now=\$\(date -u \+%Y-%m-%dT%H:%M:%SZ\)" >> "\$GITHUB_OUTPUT"/.test(pythonWorkflow);
  check(
    'the classify window can be named by a repair dispatch, and otherwise defaults to a captured run start',
    pythonWorkflow.includes('classify_since') &&
      pythonWorkflow.includes('--since "${{ inputs.classify_since || ') &&
      pythonWorkflow.includes('id: run_start') &&
      capturedInstant,
    'the classify step cannot be pointed at a chosen window, or its default is not a real captured instant, so rows a broken fire left unclassified need a hand-run script with no run record'
  );

  // ---- 7b. The window opens before the rows are written (31 Dec 2026) ----------------------------------
  //
  // The cell above passed while the job classified nothing: the instant was real, but it was captured inside the
  // classify job, which starts only after the cohorts finish. So this one plays a run through on a clock. Each job
  // starts when the jobs it needs have ended, the ingest job writes two rows, and the window is whatever instant the
  // workflow's own `--since` expression resolves to on that clock.
  const clock = simulateJobClock(pythonWorkflow, { plan: 1, ingest: 30, classify: 3 });
  const minutesIn = (job: string, m: number) => new Date(clock[job].start + m * 60_000).toISOString();
  const timeline = makeFakeClient([
    { id: 'before-the-run', title: 'Data Analyst', created_at: new Date(clock.plan.start - 3_600_000).toISOString() },
    { id: 'cohort-1', title: 'Warehouse Associate', created_at: minutesIn('ingest', 5) },
    { id: 'cohort-2', title: 'Registered Nurse - ICU', created_at: minutesIn('ingest', 25) },
  ]);
  const windowStart = new Date(clock[sinceCapturedIn(pythonWorkflow)].start).toISOString();
  const timelineOut = await fillCategoriesForRun(timeline.client, { since: windowStart });
  check(
    'a run that writes two rows classifies those two rows, and no older one',
    [...timeline.log.writtenIds].sort().join(',') === 'cohort-1,cohort-2',
    `window from ${windowStart}, rows written ${minutesIn('ingest', 5)} and ${minutesIn('ingest', 25)}: read ${timelineOut.scanned}, classified ${timeline.log.writtenIds.join(',') || 'nothing'}`
  );

  // A dry run promises to write nothing. With an empty window the classify job kept that promise by accident; with a
  // real one it would label rows the TypeScript lane inserted meanwhile, so the job itself has to stay out.
  const admits = (outputs: { skip?: string; mode: string }, classifySince?: string) =>
    classifyJobRuns(classifyJob, { plan: { result: 'success', outputs } }, { classify_since: classifySince });
  check('the classify job runs after a write run', admits({ mode: 'write-production-expire' }) === true);
  check('and stays out of a dry run', admits({ mode: 'dry-run' }) === false);
  check('and stays out of a skipped run', admits({ skip: 'true', mode: 'skipped' }) === false);
  check('and a repair dispatch still gets in on the default mode', admits({ mode: 'dry-run' }, '2026-12-28T00:00:00Z') === true);

  // ---- 8. The reclass CSV carries the stamp its hand-applied update must write -------------------------
  //
  // 28 Dec 2026: the CSV is applied by hand in SQL, so a header without `category_source` produces exactly the
  // unprovable rows this whole lane exists to remove. The column travels with the move instead.
  const reclassSrc = readFileSync(join('scripts', 'reclassify-from-export.ts'), 'utf8');
  check('the reclass CSV names category_source in its header', reclassSrc.includes('id,old_category,new_category,category_source,title'));
  check('and carries a value distinct from an ingest classification', reclassSrc.includes('rules:reclass'));

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

/**
 * A `jobs` table that charges each read for the rows it walks.
 *
 * Plain bounds on the ordered column cut the range, as the two indexes production has can. Everything else - the
 * category, `is_active`, the title, a bound on the other column - is tested row by row inside that range, until the
 * page is full. That is the most these statements can walk; a plan that starts from an index on `category` reads fewer.
 */
function makeTable(
  source: Array<{ id: string; title: string; created_at: string; category: string | null; category_source: string | null }>,
  opts: { failIdReads?: boolean; failReads?: boolean; beforeWrite?: (rows: Array<{ id: string; category: string | null }>) => void } = {}
) {
  const table = source.map((row) => ({ ...row }));
  const walked: number[] = [];
  /** The reads ordered by id, which are the slices: rows examined and rows returned, per request. */
  const sliceReads: Array<{ walked: number; returned: number }> = [];
  const written = new Set<string>();
  const from = () => {
    const bounds: Array<{ col: string; test: (row: any) => boolean }> = [];
    const filters: Array<(row: any) => boolean> = [];
    let order: [string, boolean] | null = null;
    let patch: any = null;
    let ids = new Set<string>();
    const read = (skip: number, take: number) => {
      const [col, ascending] = order!;
      if ((opts.failIdReads && col === 'id') || (opts.failReads && col === 'created_at'))
        return Promise.resolve({ data: null, error: { message: 'upstream request timeout' } });
      const range = table.filter((row) => bounds.every((b) => b.col !== col || b.test(row)));
      range.sort((a: any, b: any) => (a[col] < b[col] ? -1 : a[col] > b[col] ? 1 : a.id < b.id ? -1 : 1) * (ascending ? 1 : -1));
      const out: any[] = [];
      let n = 0;
      for (const row of range) {
        if (out.length === skip + take) break;
        n++;
        if (filters.every((f) => f(row)) && bounds.every((b) => b.test(row))) out.push(row);
      }
      walked.push(n);
      if (col === 'id') sliceReads.push({ walked: n, returned: out.length });
      return Promise.resolve({ data: out.slice(skip).map((row) => ({ ...row })), error: null });
    };
    const q: any = {
      select: () => {
        if (!patch) return q;
        opts.beforeWrite?.(table);
        const hit = table.filter((row) => ids.has(row.id) && filters.every((f) => f(row)));
        for (const row of hit) {
          Object.assign(row, patch);
          written.add(row.id);
        }
        return Promise.resolve({ data: hit.map((row) => ({ id: row.id })), error: null });
      },
      update: (payload: any) => ((patch = payload), q),
      in: (_col: string, list: string[]) => ((ids = new Set(list)), q),
      is: (col: string, value: null) => (filters.push((row) => row[col] === value), q),
      or: (expr: string) => {
        // The predicate before 1 Jan 2027, kept readable so that going back to it fails a named check above.
        if (expr === 'category.is.null,category_source.is.null') filters.push((row) => row.category === null || row.category_source === null);
        else {
          const m = expr.match(/^created_at\.(lt|gt)\.([^,]+),and\(created_at\.eq\.[^,]+,id\.(?:lt|gt)\.([^)]+)\)$/);
          if (!m) throw new Error(`makeTable cannot read or=(${expr})`);
          const [, op, at, id] = m;
          filters.push((row) =>
            op === 'lt' ? row.created_at < at || (row.created_at === at && row.id < id) : row.created_at > at || (row.created_at === at && row.id > id)
          );
        }
        return q;
      },
      eq: () => q,
      not: () => q,
      gte: (col: string, v: string) => (bounds.push({ col, test: (row) => row[col] >= v }), q),
      lte: (col: string, v: string) => (bounds.push({ col, test: (row) => row[col] <= v }), q),
      lt: (col: string, v: string) => (bounds.push({ col, test: (row) => row[col] < v }), q),
      order: (col: string, o?: { ascending?: boolean }) => ((order ??= [col, o?.ascending !== false]), q),
      limit: (n: number) => read(0, n),
      range: (a: number, b: number) => read(a, b - a + 1),
    };
    return q;
  };
  return { client: { from }, walked, sliceReads, written, row: (id: string) => table.find((r) => r.id === id)! };
}

function makeFakeClient(
  rows: Array<{ id: string; title: string | null; created_at?: string }>,
  opts: { updatedRows?: number } = {}
) {
  const log: {
    limit: number | null;
    updates: any[];
    frame: string | null;
    updateFrame: string | null;
    selects: number;
    /** Rows carried by each write statement, in order. The grouped-write cells read this. */
    statements: number[];
    /** The `>=` scope the read carried, as [column, value]. The run-scoped cells read this. */
    gte: [string, string] | null;
    /** The `order` the read carried, as [column, ascending]. */
    order: [string, boolean] | null;
    /** Every id a write statement carried, in order. The ordering cell reads this to say WHICH row was classified. */
    writtenIds: string[];
    /** Read pages the keyset asked for, so a paging cell can say how many it took. */
    pages: number;
  } = {
    limit: null,
    updates: [],
    frame: null,
    updateFrame: null,
    selects: 0,
    statements: [],
    gte: null,
    order: null,
    writtenIds: [],
    pages: 0,
  };
  const client = {
    from() {
      const q: any = {
        select: () => q,
        is: (col: string, value: null) => {
          log.frame = `${col}.is.${value}`;
          return q;
        },
        or: (expr: string) => {
          // A later page adds its cursor as an `or`; the frame is the filter the read opened with.
          log.frame ??= expr;
          return q;
        },
        eq: () => q,
        not: () => q,
        gte: (col: string, value: string) => {
          log.gte = [col, value];
          return q;
        },
        lte: () => q,
        in: () => q,
        // The one read that asks for a range is "which instant is the Nth newest row". These tables hold fewer rows
        // than that, so the answer is no row, as PostgREST answers it: 200 and an empty list.
        range: (from: number) => {
          log.order = null;
          return Promise.resolve({ data: rows.slice(from, from + 1).map((r) => ({ created_at: r.created_at })), error: null });
        },
        order: (col: string, orderOpts?: { ascending?: boolean }) => {
          // The FIRST order is the primary key; `id` is only the tie-breaker. Recording the last one made the fake
          // sort by id and hid the newest-first property the ordering cell exists for.
          if (!log.order) log.order = [col, orderOpts?.ascending !== false];
          return q;
        },
        limit: (n: number) => {
          log.limit = n;
          log.pages++;
          // Answer the way the database would: in the order asked for, cut to the page size. A fake that ignored the
          // order would let a wrong read pass, which is the defect the ordering cell exists to catch.
          // The `>=` scope applies too, to rows that state when they were created: a window that opens late reads nothing.
          const since = log.gte ? Date.parse(log.gte[1]) : -Infinity;
          const ordered = rows.filter((row) => !row.created_at || Date.parse(row.created_at) >= since);
          if (log.order?.[0] === 'created_at') {
            const direction = log.order[1] ? 1 : -1;
            ordered.sort((a, b) => (Date.parse(a.created_at || '') - Date.parse(b.created_at || '')) * direction);
          }
          return Promise.resolve({ data: ordered.slice(0, n), error: null });
        },
        update: (payload: any) => {
          log.updates.push(payload);
          const u: any = {
            eq: () => u,
            // The guard pin asserts on the frame the update carries, however it is spelled: a change of predicate has
            // to fail a named check rather than a TypeError from the stub.
            is: (col: string, value: null) => {
              log.updateFrame = `${col}.is.${value}`;
              return u;
            },
            or: (expr: string) => {
              log.updateFrame = expr;
              return u;
            },
            in: (_col: string, ids: string[]) => {
              log.statements.push(ids.length);
              log.writtenIds.push(...ids);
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

/** One job's block out of the workflow, so a match cannot come from another job. */
function jobBlock(workflow: string, job: string): string {
  const jobs = workflow.slice(workflow.indexOf('\njobs:'));
  const at = jobs.indexOf(`\n  ${job}:\n`);
  if (at === -1) throw new Error(`no job named ${job} in the workflow`);
  return jobs.slice(at + 1).split(/\n  [a-z]+:\n/)[0];
}

/** When each job starts and ends if every job starts the moment the jobs it needs have ended. */
function simulateJobClock(workflow: string, minutes: Record<string, number>): Record<string, { start: number; end: number }> {
  const clock: Record<string, { start: number; end: number }> = {};
  const at = (job: string): { start: number; end: number } => {
    if (clock[job]) return clock[job];
    const needs = /^    needs: \[?([a-z, ]+)\]?$/m.exec(jobBlock(workflow, job))?.[1].split(',').map((n) => n.trim()) ?? [];
    const start = Math.max(Date.UTC(2026, 11, 31, 6, 20), ...needs.map((n) => at(n).end));
    return (clock[job] = { start, end: start + minutes[job] * 60_000 });
  };
  Object.keys(minutes).forEach(at);
  return clock;
}

/** The job whose step captures the instant the classify step falls back to, followed through a job output if it is one. */
function sinceCapturedIn(workflow: string): string {
  const ref = /--since "\$\{\{ inputs\.classify_since \|\| ([\w.]+) \}\}"/.exec(jobBlock(workflow, 'classify'))?.[1] ?? '';
  const viaOutput = /^needs\.(\w+)\.outputs\.(\w+)$/.exec(ref);
  const job = viaOutput ? viaOutput[1] : 'classify';
  const block = jobBlock(workflow, job);
  const step = viaOutput ? new RegExp(`^      ${viaOutput[2]}: \\$\\{\\{ (.+) \\}\\}$`, 'm').exec(block)?.[1] ?? '' : ref;
  const id = /^steps\.(\w+)\.outputs\.now$/.exec(step)?.[1];
  if (!id || !new RegExp(`id: ${id}\\n\\s+run: echo "now=\\$\\(date -u `).test(block)) {
    throw new Error(`the classify window ${JSON.stringify(ref)} does not resolve to a captured instant`);
  }
  return job;
}

/** The classify job's own `if:`, evaluated. The operators it uses mean the same in JavaScript. */
function classifyJobRuns(block: string, needs: unknown, inputs: unknown): boolean {
  const condition = /^    if: \$\{\{ (.+) \}\}$/m.exec(block)?.[1];
  if (!condition) throw new Error('the classify job has no condition');
  return Boolean(new Function('always', 'needs', 'inputs', `return ${condition};`)(() => true, needs, inputs));
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
