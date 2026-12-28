/**
 * scripts/test-expiry-candidates-paging-sql.ts
 *
 * A cleanup run could only ever act on the first 1,000 expiry candidates, because the API caps a response at 1,000
 * rows and job_expiry_candidates took a limit but no cursor. The fallback PostgREST path paged and could reach the
 * run's 10,000-row budget; the preferred path could not. This file pins the paged function read, the write guard that
 * has to ship with it, and the drain both reads share.
 *
 * Why the guard is in this file rather than its own: paging widened the window between reading a row and writing it
 * from one call to up to ten, and the write carried no date guard at all. A row read on page one that a crawl re-sees
 * before the write would be expired on a last_seen_at it no longer carries. The SQL cells below are the parent's test:
 * read the row, re-see it, write - the row must survive.
 *
 * The function cells run the DEPLOYED bodies, not a re-implementation: both `create or replace function` statements
 * are read out of supabase/migrations/20261228b_job_expiry_candidates_cursor.sql and applied to an in-process Postgres
 * (PGlite). A cell that re-implemented the cursor in TypeScript would pass while production's function did something
 * else.
 *
 * Run: npx tsx scripts/test-expiry-candidates-paging-sql.ts
 */
import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { PGlite } from '@electric-sql/pglite';


const here = path.dirname(new URL(import.meta.url).pathname);
const SQL_FILE = path.resolve(here, '..', 'supabase', 'migrations', '20261228b_job_expiry_candidates_cursor.sql');

/** Every `create or replace function public.<name>(` block in the file, in the order it appears. */
function functionBlocks(sql: string, name: string): string[] {
  const marker = `create or replace function public.${name}(`;
  const blocks: string[] = [];
  let from = 0;
  for (;;) {
    const start = sql.indexOf(marker, from);
    if (start < 0) break;
    const end = sql.indexOf('\n$function$;', start);
    assert.ok(end > start, `public.${name} has a complete body in the SQL file`);
    blocks.push(sql.slice(start, end + '\n$function$;'.length));
    from = end + 1;
  }
  assert.ok(blocks.length > 0, `the SQL file carries public.${name}`);
  return blocks;
}

const DAY = 24 * 60 * 60 * 1000;
const now = new Date('2026-12-28T12:00:00.000Z');
const iso = (daysAgo: number) => new Date(now.getTime() - daysAgo * DAY).toISOString();

const NOW = iso(0);
const UNSEEN = iso(7);
const POSTED = iso(45);
const FLOOR = iso(1825);


/** Fixed ids so the never-seen block's id ordering is a fact of the fixture, not of gen_random_uuid(). */
const id = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;

async function seed(db: PGlite): Promise<void> {
  await db.exec(`
    create table public.jobs (
      id uuid primary key,
      title text not null,
      company text not null,
      source text,
      source_id text,
      source_type text,
      last_seen_at timestamptz,
      posted_at timestamptz,
      expires_at timestamptz,
      is_active boolean default true,
      status text default 'active'
    );
    create table public.job_board_seen (
      source_id text primary key,
      seen_at timestamptz not null
    );
  `);

  const rows: Array<[number, string | null, string | null, string | null, string, boolean]> = [
    // id, last_seen_at, posted_at, expires_at, source_id, expected candidate
    [1, iso(40), iso(41), iso(33), 'board-a', true], // unseen arm
    [2, null, iso(2), iso(1), 'board-b', true], // never seen, expires_at past
    [3, null, iso(60), iso(53), 'board-c', true], // never seen, max-age arm
    [4, iso(10), iso(11), iso(3), 'board-d', true], // unseen arm
    [5, iso(1), iso(2), iso(-6), 'board-e', false], // alive: nothing expired, seen today
    [6, iso(40), iso(41), iso(33), 'board-f', false], // unseen BUT the board was read yesterday: shielded
    [7, iso(1), iso(60), iso(53), 'board-g', true], // max-age arm on a recently seen row
    [8, null, iso(60), iso(53), 'board-h', true], // never seen, max-age arm - makes the null head three rows
    [9, iso(5), iso(50), iso(43), 'board-i', true], // dated, past the posted ceiling
  ];
  for (const [n, lastSeen, posted, expires, sourceId] of rows) {
    await db.query(
      `insert into public.jobs (id, title, company, source, source_id, source_type, last_seen_at, posted_at, expires_at, is_active)
       values ($1, $2, $3, 'fixture', $4, 'ats', $5, $6, $7, true)`,
      [id(n), `job ${n}`, `company ${n}`, sourceId, lastSeen, posted, expires]
    );
  }
  // Board f was read yesterday, inside the 7-day shield window.
  await db.query(`insert into public.job_board_seen (source_id, seen_at) values ('board-f', $1)`, [iso(1)]);
}

type Row = { id: string; last_seen_at: string | null };

async function callFunction(
  db: PGlite,
  args: { limit: number; afterLastSeenAt: string | null; afterId: string | null; nullsDone: boolean },
  paged: boolean
): Promise<Row[]> {
  const sql = paged
    ? `select id, last_seen_at from public.job_expiry_candidates($1, $2, $3, $4, false, $5, $6, $7, $8)`
    : `select id, last_seen_at from public.job_expiry_candidates($1, $2, $3, $4, false, $5)`;
  const params = paged
    ? [NOW, UNSEEN, POSTED, FLOOR, args.limit, args.afterLastSeenAt, args.afterId, args.nullsDone]
    : [NOW, UNSEEN, POSTED, FLOOR, args.limit];
  const res = await db.query<Row>(sql, params);
  return res.rows;
}

async function main(): Promise<void> {
  const sql = fs.readFileSync(SQL_FILE, 'utf8');
  const blocks = functionBlocks(sql, 'job_expiry_candidates');
  assert.strictEqual(blocks.length, 2, 'the migration declares the paged function and the 6-argument wrapper');

  const db = new PGlite();
  await seed(db);
  for (const block of blocks) await db.exec(block);

  // ---------------------------------------------------------------------------------------------
  // 1. The reference set: every candidate in (last_seen_at, id) order, never-seen rows first. A two-phase
  //    function cannot return that in one call by design - one call with nullsDone false stops at the end of the
  //    never-seen block - so the reference walks phase 1 and then phase 2 and concatenates. Reading only the first
  //    phase here is the stale expectation this cell was corrected for: it got [2, 3, 8] and called [1, 4, 9, 7]
  //    missing.
  // ---------------------------------------------------------------------------------------------
  const referenceNulls = await callFunction(db, { limit: 1000, afterLastSeenAt: null, afterId: null, nullsDone: false }, true);
  const referenceDated = await callFunction(db, { limit: 1000, afterLastSeenAt: null, afterId: null, nullsDone: true }, true);
  assert.ok(referenceNulls.length > 0, 'the never-seen phase returns rows');
  assert.ok(referenceDated.length > 0, 'the dated phase returns rows');
  assert.ok(referenceNulls.every((r) => r.last_seen_at === null), 'phase 1 returns only never-seen rows');
  assert.ok(referenceDated.every((r) => r.last_seen_at !== null), 'phase 2 returns only dated rows');
  const reference = [...referenceNulls, ...referenceDated];
  const referenceIds = reference.map((r) => r.id);
  assert.deepStrictEqual(
    referenceIds,
    [id(2), id(3), id(8), id(1), id(4), id(9), id(7)],
    'the reference set is every candidate in (last_seen_at, id) order, never-seen rows first'
  );
  console.log(`  [PASS] reference read: ${referenceIds.length} candidate(s) in (last_seen_at, id) order, nulls first`);

  // ---------------------------------------------------------------------------------------------
  // 2. Paging with a cursor returns that same set, in that order, with no repeat and no skip.
  //    Page size 1 puts a boundary between the two never-seen rows, which is where a single nullable
  //    timestamp cursor cannot tell "start" from "at the head of the null block".
  // ---------------------------------------------------------------------------------------------
  //    The null head is three rows, so at page size 1 and 2 it is LONGER THAN ONE PAGE. That is the shape the first
  //    version of this walk got wrong: it paged to the end of the null head, got a short page, read it as the end of
  //    the set and reported reachedEnd true with the dated rows never read. Found by the job-write lane running both
  //    migrations; this cell is the guard for it.
  for (const pageSize of [1, 2]) {
    const collected: string[] = [];
    let afterLastSeenAt: string | null = null;
    let afterId: string | null = null;
    let nullsDone = false;
    let pages = 0;
    for (;;) {
      const page = await callFunction(db, { limit: pageSize, afterLastSeenAt, afterId, nullsDone }, true);
      pages += 1;
      collected.push(...page.map((r) => r.id));
      if (page.length < pageSize) {
        // A short page ends a PHASE, not the set: the never-seen rows come first, so their end is where the dated rows
        // begin. This is the rule the function's p_nulls_done flag exists for.
        if (!nullsDone) {
          nullsDone = true;
          afterLastSeenAt = null;
          afterId = null;
          continue;
        }
        break;
      }
      const last = page[page.length - 1];
      afterLastSeenAt = last.last_seen_at;
      afterId = last.id;
      assert.ok(pages <= 20, 'paging terminates');
    }
    assert.deepStrictEqual(collected, referenceIds, `page size ${pageSize}: the paged read equals the reference set in order`);
    assert.strictEqual(new Set(collected).size, collected.length, `page size ${pageSize}: no row is returned twice`);
    assert.strictEqual(collected.length, referenceIds.length, `page size ${pageSize}: every row is read, including the dated ones after a long null head`);
    console.log(`  [PASS] page size ${pageSize}: ${collected.length} row(s) over ${pages} page(s) across the phase boundary`);
  }

  // ---------------------------------------------------------------------------------------------
  // 3. The never-seen block specifically: the first page's last row has a null last_seen_at, and the
  //    next page must continue on id alone rather than restart at the head.
  // ---------------------------------------------------------------------------------------------
  const firstNullPage = await callFunction(db, { limit: 1, afterLastSeenAt: null, afterId: null, nullsDone: false }, true);
  assert.strictEqual(firstNullPage[0].last_seen_at, null, 'the head of the order is a never-seen row');
  const secondNullPage = await callFunction(
    db,
    { limit: 1, afterLastSeenAt: firstNullPage[0].last_seen_at, afterId: firstNullPage[0].id, nullsDone: false },
    true
  );
  assert.notStrictEqual(secondNullPage[0]?.id, firstNullPage[0].id, 'a null-timestamp cursor advances instead of restarting');
  assert.strictEqual(secondNullPage[0]?.last_seen_at, null, 'the second never-seen row is still inside the null block');
  console.log('  [PASS] null block: a cursor of (null, id) continues on id alone');

  // ---------------------------------------------------------------------------------------------
  // 4. Control: the 6-argument wrapper is one page and cannot move. This is the ceiling the card
  //    exists to remove, kept as a cell so the wrapper's behaviour is a fact and not an assumption.
  // ---------------------------------------------------------------------------------------------
  const wrapperA = await callFunction(db, { limit: 1, afterLastSeenAt: null, afterId: null, nullsDone: false }, false);
  const wrapperB = await callFunction(db, { limit: 1, afterLastSeenAt: null, afterId: null, nullsDone: false }, false);
  assert.strictEqual(wrapperA[0].id, wrapperB[0].id, 'the 6-argument wrapper returns the same first page every call');
  console.log('  [PASS] control: the 6-argument signature is one page, so two calls read the same row');

  // ---------------------------------------------------------------------------------------------
  // 5. The shield survives paging: the row whose board was read yesterday appears on no page.
  // ---------------------------------------------------------------------------------------------
  assert.ok(!referenceIds.includes(id(6)), 'the board-seen shield excludes the stale row whose board was read');
  console.log('  [PASS] shield: a stale row on a recently read board is in no page');

  // ---------------------------------------------------------------------------------------------
  // 6. The write guard, in SQL: read the row, re-see it, write. The row must survive.
  // ---------------------------------------------------------------------------------------------
  const target = id(1);
  await db.query(`update public.jobs set last_seen_at = $1 where id = $2`, [NOW, target]); // the crawl re-sees it
  const guarded = await db.query(
    `update public.jobs set status = 'expired', is_active = false
      where id = $1 and last_seen_at < $2`,
    [target, UNSEEN]
  );
  assert.strictEqual((guarded as any).affectedRows ?? 0, 0, 'a re-seen row no longer meets the unseen rule and is not expired');
  const stillActive = await db.query<{ is_active: boolean }>(`select is_active from public.jobs where id = $1`, [target]);
  assert.strictEqual(stillActive.rows[0].is_active, true, 'the re-seen row is still active');

  // The control: the same write without the guard would have expired it, which is what shipped before this card.
  const unguarded = await db.query(`update public.jobs set status = 'expired', is_active = false where id = $1`, [target]);
  assert.strictEqual((unguarded as any).affectedRows ?? 1, 1, 'without the guard the same write expires the re-seen row');
  console.log('  [PASS] write guard: a row re-seen between read and write survives; without the guard it would not');

  console.log('\nAll expiry paging SQL cells passed.');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
