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
  // 3. The shared drain: page accounting, the truncation rule, and the cursor shape.
  // ---------------------------------------------------------------------------------------------
  const corpus = [1, 2, 3, 4, 5].map((n) => ({ id: id(n), last_seen_at: n <= 2 ? null : iso(n) }));
  const seen: Array<{ cursor: any; limit: number }> = [];
  const readAll = async (cursor: any, limit: number) => {
    seen.push({ cursor, limit });
    const start = cursor ? corpus.findIndex((r) => r.id === cursor.id) + 1 : 0;
    return { data: corpus.slice(start, start + limit), error: null };
  };
  const drained = await drainExpiryPages(readAll, { pageSize: 2, maxRows: MAX_EXPIRY_ROWS_PER_RUN });
  assert.deepStrictEqual(drained.rows.map((r) => r.id), corpus.map((r) => r.id), 'the drain reads the set once, in order');
  assert.strictEqual(drained.pagesRead, 3, 'two full pages and a short one');
  assert.strictEqual(drained.reachedEnd, true, 'a short page ends the set');
  assert.strictEqual(drained.truncated, false, 'the end of the set is not a truncation');
  assert.deepStrictEqual(seen[1].cursor, { lastSeenAt: null, id: id(2) }, 'the cursor carries a null timestamp with its id');
  assert.strictEqual(seen[0].limit, 2, 'the first page asks for the page size');
  console.log('  [PASS] drain: order, page count, end of set, and the null-timestamp cursor');

  // ---------------------------------------------------------------------------------------------
  // 4. Stopping at the bound is a truncation and says so; it is not the end of the set.
  // ---------------------------------------------------------------------------------------------
  const bounded = await drainExpiryPages(readAll, { pageSize: 2, maxRows: 3 });
  assert.strictEqual(bounded.rows.length, 3, 'the drain stops at the run bound');
  assert.strictEqual(bounded.truncated, true, 'stopping at the bound is a truncation and says so');
  assert.strictEqual(bounded.reachedEnd, false, 'the bound is not the end of the set');
  console.log('  [PASS] the bound is a truncation, not the end of the set');

  // ---------------------------------------------------------------------------------------------
  // 5. The resume path: the caller makes the first page itself, so a short first page must not
  //    trigger a second call. That is what keeps the "is the function applied" check from costing a
  //    duplicate read.
  // ---------------------------------------------------------------------------------------------
  let resumedCalls = 0;
  const resumed = await drainExpiryPages(
    async () => {
      resumedCalls += 1;
      return { data: [], error: null };
    },
    { pageSize: 1000, maxRows: MAX_EXPIRY_ROWS_PER_RUN, resume: { rows: corpus.slice(0, 3), pagesRead: 1 } }
  );
  assert.strictEqual(resumedCalls, 0, 'a short first page is the end of the set, so the drain asks for nothing more');
  assert.strictEqual(resumed.reachedEnd, true, 'a resumed short page reports the end');
  assert.strictEqual(resumed.pagesRead, 1, 'the resumed page is counted');

  const resumedCursors: any[] = [];
  const continued = await drainExpiryPages(
    async (cursor: any, limit: number) => {
      resumedCursors.push(cursor);
      const start = cursor ? corpus.findIndex((r) => r.id === cursor.id) + 1 : 0;
      return { data: corpus.slice(start, start + limit), error: null };
    },
    { pageSize: 2, maxRows: MAX_EXPIRY_ROWS_PER_RUN, resume: { rows: corpus.slice(0, 3), pagesRead: 1 } }
  );
  assert.deepStrictEqual(
    resumedCursors[0],
    { lastSeenAt: iso(3), id: id(3) },
    'a full first page continues from the last row it was given'
  );
  assert.deepStrictEqual(resumedCursors[1], { lastSeenAt: iso(5), id: id(5) }, 'and then from the last row of the page it read');
  assert.strictEqual(continued.rows.length, 5, 'the resumed drain reads the rest of the set without repeating the first page');
  assert.strictEqual(continued.pagesRead, 3, 'the resumed page counts toward the pages read');
  console.log('  [PASS] resume: short first page ends the set, full first page continues from its cursor');

  console.log('\nAll expiry paging caller cells passed.');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
