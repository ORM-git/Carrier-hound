/**
 * scripts/test-expiry-candidates-paging.ts
 *
 * The caller half of the expiry paging card (28 Dec 2026): the drain both reads share, and the write guard that has to
 * ship with it.
 *
 * Why the guard: paging widened the window between reading a candidate and writing it from one call to up to ten, and
 * the write carried no date guard at all. A row read on page one that a crawl re-sees before the write would be expired
 * on a last_seen_at it no longer carries. The guard re-asserts the rule that selected the row in the UPDATE's own
 * WHERE, one predicate per reason bucket, because the mark loop already groups ids by bucket.
 *
 * The SQL half - the paged function body, the never-seen cursor block, the shield, and the same re-see-then-write case
 * against a real Postgres - is scripts/test-expiry-candidates-paging-sql.ts, because it needs PGlite and this file does
 * not.
 *
 * Run: npx tsx scripts/test-expiry-candidates-paging.ts
 */
import * as assert from 'assert';

import {
  MAX_EXPIRY_ROWS_PER_RUN,
  drainExpiryPages,
  expiryUpdateGuard,
  expiryUpdateQuery,
  type ExpiryWindow,
} from './cleanup';

const DAY = 24 * 60 * 60 * 1000;
const now = new Date('2026-12-28T12:00:00.000Z');
const iso = (daysAgo: number) => new Date(now.getTime() - daysAgo * DAY).toISOString();

const NOW = iso(0);
const UNSEEN = iso(7);
const POSTED = iso(45);
const FLOOR = iso(1825);

const window: ExpiryWindow = {
  nowIso: NOW,
  unseenCutoff: UNSEEN,
  postedCutoff: POSTED,
  usablePostedFloor: FLOOR,
  skipUnseenCheck: false,
};

const id = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;

async function main(): Promise<void> {
  // ---------------------------------------------------------------------------------------------
  // 1. The guard's clauses, per reason bucket: the rule that selected the row, not a new rule.
  // ---------------------------------------------------------------------------------------------
  assert.deepStrictEqual(expiryUpdateGuard('unseen', window), [
    { column: 'last_seen_at', op: 'lt', value: UNSEEN },
  ]);
  assert.deepStrictEqual(expiryUpdateGuard('max-age', window), [
    { column: 'posted_at', op: 'lt', value: POSTED },
    { column: 'posted_at', op: 'gte', value: FLOOR },
  ]);
  assert.deepStrictEqual(expiryUpdateGuard('expires_at', window), [
    { column: 'expires_at', op: 'lt', value: NOW },
  ]);
  console.log('  [PASS] guard clauses per bucket');

  // ---------------------------------------------------------------------------------------------
  // 2. The chunk update carries them, addresses the chunk by id, and asks for the ids it wrote so
  //    the run's tally is the number actually expired rather than the number it tried.
  // ---------------------------------------------------------------------------------------------
  const calls: string[][] = [];
  const builder: any = {
    update: (payload: any) => (calls.push(['update', JSON.stringify(payload)]), builder),
    in: (col: string, vals: string[]) => (calls.push(['in', col, String(vals.length)]), builder),
    lt: (col: string, value: string) => (calls.push(['lt', col, value]), builder),
    gte: (col: string, value: string) => (calls.push(['gte', col, value]), builder),
    select: (cols: string) => (calls.push(['select', cols]), builder),
  };
  const client: any = { from: (table: string) => (calls.push(['from', table]), builder) };

  expiryUpdateQuery(client, ['a', 'b'], { status: 'expired' }, 'unseen', window).select('id');
  assert.ok(calls.some((c) => c[0] === 'in' && c[1] === 'id' && c[2] === '2'), 'the chunk is addressed by id');
  assert.ok(
    calls.some((c) => c[0] === 'lt' && c[1] === 'last_seen_at' && c[2] === UNSEEN),
    'the chunk update re-asserts the unseen rule in its own WHERE'
  );
  assert.ok(calls.some((c) => c[0] === 'select' && c[1] === 'id'), 'the update asks for the ids it wrote');

  calls.length = 0;
  expiryUpdateQuery(client, ['a'], { status: 'expired' }, 'max-age', window);
  assert.ok(calls.some((c) => c[0] === 'lt' && c[1] === 'posted_at'), 'the max-age bucket asserts the posted cutoff');
  assert.ok(calls.some((c) => c[0] === 'gte' && c[1] === 'posted_at'), 'the max-age bucket asserts the usable floor');
  console.log('  [PASS] the chunk update carries its bucket\'s rule and reports what it wrote');

  // ---------------------------------------------------------------------------------------------
  // 3. The shared drain: two phases, page accounting, the truncation rule, and the cursor shape.
  //
  //    The corpus is deliberately a never-seen head LONGER THAN ONE PAGE (three null rows at page size two). That is
  //    the shape that broke the first version of this walk: with a single nullable cursor the read paged to the end of
  //    the null head, got a short page, read it as the end of the set, and reported reachedEnd true with the dated rows
  //    never read. The job-write lane found it by running both migrations; this cell is the guard for it.
  // ---------------------------------------------------------------------------------------------
  const nulls = [1, 2, 3].map((n) => ({ id: id(n), last_seen_at: null as string | null }));
  const dated = [4, 5, 6].map((n) => ({ id: id(n), last_seen_at: iso(n) }));
  const corpus = [...nulls, ...dated];

  const seen: Array<{ cursor: any; limit: number; phase: string }> = [];
  const readAll = async (cursor: any, limit: number, phase: 'nulls' | 'dated') => {
    seen.push({ cursor, limit, phase });
    const pool = phase === 'nulls' ? nulls : dated;
    // A cursor whose id is not in this phase's pool is the start of the phase, which is what a phase switch hands over.
    const start = cursor ? pool.findIndex((r) => r.id === cursor.id) + 1 : 0;
    return { data: pool.slice(start, start + limit), error: null };
  };

  const drained = await drainExpiryPages(readAll, { pageSize: 2, maxRows: MAX_EXPIRY_ROWS_PER_RUN });
  assert.deepStrictEqual(
    drained.rows.map((r) => r.id),
    corpus.map((r) => r.id),
    'a null head longer than a page does not end the walk: every dated row is read after it'
  );
  assert.strictEqual(drained.reachedEnd, true, 'the set ends only at the end of the dated phase');
  assert.strictEqual(drained.truncated, false, 'the end of the set is not a truncation');
  assert.strictEqual(drained.pagesRead, 4, 'two pages of nulls (2 + 1) and two of dated rows (2 + 1)');
  assert.deepStrictEqual(seen.map((s) => s.phase), ['nulls', 'nulls', 'dated', 'dated'], 'the walk crosses the phase boundary once');
  assert.deepStrictEqual(seen[1].cursor, { lastSeenAt: null, id: id(2) }, 'inside the null phase the cursor carries a null timestamp with its id');
  assert.strictEqual(seen[2].cursor, null, 'the dated phase starts with no dated cursor');
  console.log('  [PASS] drain: a null head longer than a page is crossed, not treated as the end of the set');

  // ---------------------------------------------------------------------------------------------
  // 4. Stopping at the bound is a truncation and says so; it is not the end of the set.
  // ---------------------------------------------------------------------------------------------
  const bounded = await drainExpiryPages(readAll, { pageSize: 2, maxRows: 3 });
  assert.strictEqual(bounded.rows.length, 3, 'the drain stops at the run bound');
  assert.strictEqual(bounded.truncated, true, 'stopping at the bound is a truncation and says so');
  assert.strictEqual(bounded.reachedEnd, false, 'the bound is not the end of the set');
  console.log('  [PASS] the bound is a truncation, not the end of the set');

  // ---------------------------------------------------------------------------------------------
  // 5. The resume path: the caller reads the first page itself, so it must tell the drain which phase to continue in.
  //    A short first page in the null phase hands over to the dated phase; it is not the end of the set.
  // ---------------------------------------------------------------------------------------------
  const firstPage = await readAll(null, 2, 'nulls');
  const resumed = await drainExpiryPages(readAll, {
    pageSize: 2,
    maxRows: MAX_EXPIRY_ROWS_PER_RUN,
    resume: { rows: firstPage.data, pagesRead: 1, phase: firstPage.data.length < 2 ? 'dated' : 'nulls' },
  });
  assert.deepStrictEqual(resumed.rows.map((r) => r.id), corpus.map((r) => r.id), 'a resumed walk still reads the whole set');

  const shortFirst = await readAll({ lastSeenAt: null, id: id(2) }, 2, 'nulls');
  const resumedShort = await drainExpiryPages(readAll, {
    pageSize: 2,
    maxRows: MAX_EXPIRY_ROWS_PER_RUN,
    resume: { rows: shortFirst.data, pagesRead: 1, phase: shortFirst.data.length < 2 ? 'dated' : 'nulls' },
  });
  assert.deepStrictEqual(
    resumedShort.rows.map((r) => r.id),
    [id(3), id(4), id(5), id(6)],
    'a short first null page hands over to the dated phase rather than ending the read'
  );
  assert.strictEqual(resumedShort.reachedEnd, true, 'and the read ends only after the dated rows');
  console.log('  [PASS] resume: a short null page hands over to the dated phase');

  console.log('\nAll expiry paging caller cells passed.');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
