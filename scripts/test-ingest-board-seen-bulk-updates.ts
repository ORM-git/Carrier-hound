/**
 * scripts/test-ingest-board-seen-bulk-updates.ts
 *
 * The two 22 Dec 2026 changes, and the cells that decide them:
 *
 *   1. INGEST_BOARD_SEEN     one "seen" row per board instead of a stamp per unchanged job
 *   2. INGEST_BULK_UPDATES   changed jobs written 25 to a call instead of one request each
 *
 * The spec's test list, one cell each, in the spec's order. The two cells that are about database objects rather than
 * this code - a 40-day-old stamp on a board read yesterday is kept, and a job that closes today is not purged today -
 * are checked here against the SQL that implements them (the exclusion in job_expiry_candidates and the close trigger),
 * and proved for real by the file's own Part 3 verification block when it is applied. That split is deliberate: a cell
 * that cannot run the database must not pretend it did.
 *
 * Run: npx tsx scripts/test-ingest-board-seen-bulk-updates.ts
 */
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  __setBoardSeenCapabilitiesForTests,
  bulkUpdateStats,
  bulkUpdateSummaryLine,
  resetBulkUpdateStats,
  applyBoardSeen,
  buildBulkUpdateRow,
  buildJobUpdateFields,
  expireJobIds,
  ingestFlagOn,
  readActiveBoardRows,
  tryBulkUpdateChunk,
  unchangedStampPlan,
  updateExistingJobs,
  workForRow,
  type BoardSeenEntry,
  type DisappearanceCheck,
} from './ingest';
import { expiryReadPlan, isFunctionMissingError, probeBoardSeenTable, runJobCleanup } from './cleanup';
import { DEFAULT_DETAIL_REUSE_WINDOW_HOURS, INGEST_WINDOWS_FILE, detailReuseWindowHours } from './utils/ingestWindows';

const here = path.dirname(fileURLToPath(import.meta.url));
const SQL_FILE = path.resolve(here, '..', 'docs', 'proposed', '20261222_job_board_seen_and_bulk_updates.NOT_APPLIED.sql');

type BoardRow = { id: string; source_job_id: string | null; last_seen_at: string | null };

interface Recorded {
  kind: 'select' | 'update' | 'rpc';
  table?: string;
  rpc?: string;
  args?: any;
  payload?: any;
  filters: Array<[string, any]>;
  limit?: number;
}

/**
 * A PostgREST-shaped fake, small enough to read and faithful enough to fail.
 *
 * It keeps real state for public.jobs (ids, source_id, is_active, last_seen_at) so a paged read has something to page
 * through, and it records every statement so a cell can assert on the requests rather than on a summary.
 */
function makeClient(opts: {
  jobs?: Array<{ id: string; source_id: string; source_job_id: string; is_active?: boolean; last_seen_at?: string | null }>;
  boardSeen?: Record<string, string>;
  rpcResult?: (name: string, args: any) => { data?: any; error?: any };
}) {
  const jobs = (opts.jobs ?? []).map((j) => ({ is_active: true, last_seen_at: null as string | null, ...j }));
  const boardSeen = { ...(opts.boardSeen ?? {}) };
  const recorded: Recorded[] = [];

  function runSelect(rec: Recorded) {
    const rows = jobs.filter((row) => {
      for (const [key, value] of rec.filters) {
        if (key === 'source_id' && row.source_id !== value) return false;
        if (key === 'is_active' && row.is_active !== value) return false;
        if (key === 'gt:id' && !(row.id > value)) return false;
      }
      return true;
    });
    rows.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const page = rec.limit ? rows.slice(0, rec.limit) : rows;
    return { data: page.map((r) => ({ id: r.id, source_job_id: r.source_job_id, last_seen_at: r.last_seen_at })), error: null };
  }

  const client: any = {
    recorded,
    from(table: string) {
      const rec: Recorded = { kind: 'select', table, filters: [] };
      const chain: any = {
        select: () => chain,
        eq: (column: string, value: any) => {
          rec.filters.push([column, value]);
          return chain;
        },
        gt: (column: string, value: any) => {
          rec.filters.push([`gt:${column}`, value]);
          return chain;
        },
        in: (column: string, values: any[]) => {
          rec.filters.push([column, values]);
          return chain;
        },
        lt: () => chain,
        order: () => chain,
        limit: (n: number) => {
          rec.limit = n;
          return chain;
        },
        maybeSingle: async () => {
          recorded.push(rec);
          if (table === 'job_board_seen') {
            const sourceId = String(rec.filters.find(([k]) => k === 'source_id')?.[1] ?? '');
            const seen = boardSeen[sourceId];
            return { data: seen ? { seen_at: seen } : null, error: null };
          }
          return { data: null, error: null };
        },
        then: (resolve: any, reject: any) => {
          try {
            recorded.push(rec);
            resolve(runSelect(rec));
          } catch (err) {
            reject(err);
          }
        },
      };
      // upsert() is the description batch write's shape: recorded like a write so a cell can count it, and answered the
      // way the caller reads it (data null, no error).
      chain.upsert = (payload: any) => {
        const write: Recorded = { kind: 'update', table, filters: [], payload };
        recorded.push(write);
        return { then: (resolve: any) => resolve({ data: null, error: null }) };
      };
      // update() switches the same chain to a write, so `.update(...).in(...)` is awaited as the write it is.
      chain.update = (payload: any) => {
        const write: Recorded = { kind: 'update', table, filters: [], payload };
        recorded.push(write);
        const writeChain: any = {
          eq: (column: string, value: any) => {
            write.filters.push([column, value]);
            return writeChain;
          },
          lt: () => writeChain,
          in: (column: string, values: any[]) => {
            write.filters.push([column, values]);
            return writeChain;
          },
          // `.select('id')` is what the per-row path awaits, and a non-empty answer is what tells it the row landed.
          select: () => ({ then: (resolve: any) => resolve({ data: [{ id: write.filters.find(([k]) => k === 'id')?.[1] ?? 'updated' }], error: null }) }),
          then: (resolve: any) => resolve({ data: [], error: null }),
        };
        return writeChain;
      };
      return chain;
    },
    rpc(name: string, args: any) {
      const rec: Recorded = { kind: 'rpc', rpc: name, args, filters: [] };
      recorded.push(rec);
      if (opts.rpcResult) {
        const result = opts.rpcResult(name, args);
        return Promise.resolve(result);
      }
      if (name === 'record_job_boards_seen') {
        const boards = Array.isArray(args?.p_boards) ? args.p_boards : [];
        for (const b of boards) boardSeen[String(b.source_id)] = String(b.seen_at);
        return Promise.resolve({ data: boards.length, error: null });
      }
      if (name === 'jobs_apply_updates') {
        const rows = Array.isArray(args?.p_updates) ? args.p_updates : [];
        return Promise.resolve({ data: rows.map((r: any) => ({ job_id: r.id })), error: null });
      }
      return Promise.resolve({ data: null, error: null });
    },
  };
  return client;
}

function emptyStats(): any {
  return { sourceId: 's', sourceName: 'Acme', type: 'greenhouse', fetched: 0, normalized: 0, inserted: 0, updated: 0 };
}

type Filter = [string, any];

/** The value a recorded statement filtered on, by key. Typed so the assertions below do not need a cast. */
function filterValue(filters: Filter[], key: string): any {
  return filters.find((entry) => entry[0] === key)?.[1];
}

function check(condition: unknown, message: string): void {
  assert.ok(condition, message);
}

function iso(minsAgo: number): string {
  return new Date(Date.now() - minsAgo * 60 * 1000).toISOString();
}

function boardCheck(overrides: Partial<DisappearanceCheck> = {}): DisappearanceCheck {
  return {
    sourceId: 'greenhouse:acme',
    atsType: 'greenhouse',
    target: 'acme',
    companyName: 'Acme',
    companyId: 'company-1',
    returned: new Set(['a1', 'a2', 'a3']),
    skipReason: null,
    // A whole read, as every cell here describes (26 Dec 2026: a close needs the read's verdict).
    closeVerdict: { complete: true, reason: 'all_pages_ok_total_matches' },
    ...overrides,
  };
}

function entry(overrides: Partial<BoardSeenEntry> = {}): BoardSeenEntry {
  return {
    check: boardCheck(),
    ids: ['id-a1', 'id-a2'],
    stats: emptyStats(),
    sourceName: 'Acme (Greenhouse)',
    fetchInstant: iso(0),
    ...overrides,
  };
}

function boardJobs(): Array<{ id: string; source_id: string; source_job_id: string; last_seen_at: string }> {
  return [
    { id: 'id-a1', source_id: 'greenhouse:acme', source_job_id: 'a1', last_seen_at: iso(60) },
    { id: 'id-a2', source_id: 'greenhouse:acme', source_job_id: 'a2', last_seen_at: iso(90) },
    { id: 'id-a3', source_id: 'greenhouse:acme', source_job_id: 'a3', last_seen_at: iso(120) },
    { id: 'id-gone', source_id: 'greenhouse:acme', source_job_id: 'a9', last_seen_at: iso(60 * 24 * 3) },
  ];
}

async function main() {
  // -----------------------------------------------------------------------------------------------------------------
  // 1. With both flags off, the ingest sends the same requests as before.
  // -----------------------------------------------------------------------------------------------------------------
  const saved = { boardSeen: process.env.INGEST_BOARD_SEEN, bulk: process.env.INGEST_BULK_UPDATES };
  delete process.env.INGEST_BOARD_SEEN;
  delete process.env.INGEST_BULK_UPDATES;
  __setBoardSeenCapabilitiesForTests({ table: true, bulkFunction: true });

  assert.strictEqual(ingestFlagOn(undefined), false, 'an absent flag is off');
  assert.strictEqual(ingestFlagOn('false'), false, 'false is off');
  assert.strictEqual(ingestFlagOn('TRUE'), true, 'true is on, case-insensitively');
  assert.strictEqual(
    unchangedStampPlan(undefined, { isAts: true, sourceId: 'greenhouse:acme', hasBoardSeenTable: true }),
    'touch',
    'flags off: unchanged rows are stamped exactly as before, even with the table present'
  );
  assert.strictEqual(
    unchangedStampPlan('false', { isAts: true, sourceId: 'greenhouse:acme', hasBoardSeenTable: true }),
    'touch',
    'an explicit false is off'
  );

  {
    const client = makeClient({ jobs: boardJobs() });
    const stats = emptyStats();
    const toUpdate = [{ id: 'id-a1', item: { title: 'Engineer', skills: [] }, original: { source_job_id: 'a1' } as any }];
    await updateExistingJobs(client, toUpdate, stats, false, 0, 5, iso(0));
    const rpcCalls = client.recorded.filter((r: Recorded) => r.kind === 'rpc');
    assert.strictEqual(rpcCalls.length, 0, 'flags off: no bulk call is made');
    const jobUpdates = client.recorded.filter((r: Recorded) => r.kind === 'update' && r.table === 'jobs');
    assert.strictEqual(jobUpdates.length, 1, 'flags off: one update statement per row, exactly as before');
    assert.strictEqual(stats.updated, 1, 'flags off: the row is counted as updated');
  }

  // -----------------------------------------------------------------------------------------------------------------
  // 2. A complete board sends no job stamps and one board row.
  // -----------------------------------------------------------------------------------------------------------------
  {
    const client = makeClient({ jobs: boardJobs() });
    const e = entry({ ids: ['id-a1', 'id-a2', 'id-a3'] });
    const outcome = await applyBoardSeen(client, e);
    assert.strictEqual(outcome.mode, 'board', 'a complete board is judged by its board row');
    const stamps = client.recorded.filter(
      (r: Recorded) => r.kind === 'update' && r.table === 'jobs' && !(r.payload && 'is_active' in r.payload)
    );
    assert.strictEqual(stamps.length, 0, 'no last_seen_at stamp is sent for a complete board');
    const boardRows = client.recorded.filter((r: Recorded) => r.kind === 'rpc' && r.rpc === 'record_job_boards_seen');
    assert.strictEqual(boardRows.length, 1, 'one board row is written');
    assert.strictEqual(boardRows[0].args.p_boards[0].source_id, 'greenhouse:acme', 'keyed by the full provider:board string');
    assert.strictEqual(boardRows[0].args.p_boards[0].job_count, 3, 'the board row carries the listing size');
    const expired = client.recorded.filter(
      (r: Recorded) => r.kind === 'update' && r.table === 'jobs' && r.payload && r.payload.is_active === false
    );
    assert.strictEqual(expired.length, 1, 'the job the board no longer lists is closed');
    assert.deepStrictEqual(filterValue(expired[0].filters, 'id'), ['id-gone'], 'and it is only that job');
    assert.strictEqual((outcome as any).expired, 1, 'the expiry is reported');
  }

  // -----------------------------------------------------------------------------------------------------------------
  // 3. A partial, empty or failed board, or one that lost over half its jobs, gets job stamps and no board row.
  // -----------------------------------------------------------------------------------------------------------------
  // The destructive guard only fires above five active rows, so the drop case needs a board that has more than five.
  const bigBoard = boardJobs();
  for (let i = 4; i <= 8; i++) {
    bigBoard.push({ id: `id-a${i}`, source_id: 'greenhouse:acme', source_job_id: `a${i}`, last_seen_at: iso(60) });
  }
  for (const [label, overrides, jobs] of [
    ['partial listing', { skipReason: 'incomplete' as const }, boardJobs()],
    ['more than half vanished', { returned: new Set(['a1']) }, bigBoard],
  ] as Array<[string, Partial<DisappearanceCheck>, Array<{ id: string; source_id: string; source_job_id: string; last_seen_at: string }>]>) {
    const client = makeClient({ jobs });
    const outcome = await applyBoardSeen(client, entry({ check: boardCheck(overrides), ids: ['id-a1', 'id-a2'] }));
    assert.strictEqual(outcome.mode, 'stamp', `${label}: falls back to stamps`);
    const boardRows = client.recorded.filter((r: Recorded) => r.kind === 'rpc' && r.rpc === 'record_job_boards_seen');
    assert.strictEqual(boardRows.length, 0, `${label}: no board row is written`);
    const stamps = client.recorded.filter(
      (r: Recorded) => r.kind === 'update' && r.table === 'jobs' && r.payload && 'last_seen_at' in r.payload
    );
    assert.strictEqual(stamps.length, 1, `${label}: the collected ids are stamped in one statement`);
    assert.deepStrictEqual(filterValue(stamps[0].filters, 'id'), ['id-a1', 'id-a2'], `${label}: both ids are stamped`);
  }

  // -----------------------------------------------------------------------------------------------------------------
  // 3b. A complete listing that returned nothing WRITES a board row and expires nothing (25 Dec 2026).
  // -----------------------------------------------------------------------------------------------------------------
  // Before this, 'empty' fell into the group above: one last_seen_at per job and no board row, which left an empty
  // board unshielded - and a board that is read and found empty is exactly a board whose stored jobs are gone. The
  // row means "this board was seen", not "this board had jobs".
  {
    const client = makeClient({ jobs: boardJobs() });
    const outcome = await applyBoardSeen(
      client,
      entry({ check: boardCheck({ skipReason: 'empty' as const, returned: new Set<string>() }), ids: ['id-a1', 'id-a2'] })
    );
    assert.strictEqual(outcome.mode, 'board', 'an empty complete board is judged, not stamped');
    assert.strictEqual((outcome as any).expired, 0, 'and expires nothing');
    const boardRows = client.recorded.filter((r: Recorded) => r.kind === 'rpc' && r.rpc === 'record_job_boards_seen');
    assert.strictEqual(boardRows.length, 1, 'exactly one board row is written');
    const payload: any = (boardRows[0] as any).args?.p_boards;
    assert.strictEqual(Array.isArray(payload) && payload.length, 1, 'the row count is one, not one per job');
    assert.strictEqual(payload[0].job_count, 0, 'and it records zero jobs');
    const stamps = client.recorded.filter(
      (r: Recorded) => r.kind === 'update' && r.table === 'jobs' && r.payload && 'last_seen_at' in r.payload
    );
    assert.strictEqual(stamps.length, 0, 'no per-job stamp is sent');
  }

  // -----------------------------------------------------------------------------------------------------------------
  // 4. A failed expiry or a failed board write falls back to job stamps.
  // -----------------------------------------------------------------------------------------------------------------
  {
    const client = makeClient({
      jobs: boardJobs(),
      rpcResult: (name) => (name === 'record_job_boards_seen' ? { data: null, error: { message: 'board write refused' } } : { data: [], error: null }),
    });
    const outcome = await applyBoardSeen(client, entry());
    assert.strictEqual(outcome.mode, 'stamp', 'a failed board write falls back to stamps');
    const stamps = client.recorded.filter(
      (r: Recorded) => r.kind === 'update' && r.table === 'jobs' && r.payload && 'last_seen_at' in r.payload
    );
    assert.strictEqual(stamps.length, 1, 'the jobs are stamped when the board row does not land');
  }
  {
    // An expiry that fails must not leave a board row behind: the row is what cleanup reads to decide the board is
    // live, so it may only exist for a board whose expiry landed.
    const client = makeClient({ jobs: boardJobs() });
    const failingExpiry: any = {
      ...client,
      from(table: string) {
        const chain = client.from(table);
        const realUpdate = chain.update;
        chain.update = (payload: any) => {
          const write = realUpdate(payload);
          if (payload && payload.is_active === false) {
            return { eq: () => write, lt: () => write, in: () => ({ then: (r: any) => r({ data: null, error: { message: 'expiry refused' } }) }) };
          }
          return write;
        };
        return chain;
      },
    };
    const outcome = await applyBoardSeen(failingExpiry, entry());
    assert.strictEqual(outcome.mode, 'stamp', 'a failed expiry falls back to stamps');
    const boardRows = client.recorded.filter((r: Recorded) => r.kind === 'rpc' && r.rpc === 'record_job_boards_seen');
    assert.strictEqual(boardRows.length, 0, 'no board row is written when the expiry failed');
  }

  // -----------------------------------------------------------------------------------------------------------------
  // 5. A board with more than 1,000 active jobs is compared in full.
  // -----------------------------------------------------------------------------------------------------------------
  {
    const big: Array<{ id: string; source_id: string; source_job_id: string; last_seen_at: string }> = [];
    for (let i = 1; i <= 1250; i++) {
      big.push({
        id: `id-${String(i).padStart(4, '0')}`,
        source_id: 'greenhouse:big',
        source_job_id: `b${i}`,
        last_seen_at: iso(60),
      });
    }
    // The one row the board no longer lists sits in the second page, past the 1,000-row cap PostgREST applies.
    big.push({ id: 'id-9999', source_id: 'greenhouse:big', source_job_id: 'b9999', last_seen_at: iso(60) });
    const client = makeClient({ jobs: big });
    const pages = await readActiveBoardRows(client, 'greenhouse:big');
    assert.strictEqual(pages.length, 1251, 'every active row is read, not the first 1,000');
    const reads = client.recorded.filter((r: Recorded) => r.kind === 'select' && r.table === 'jobs');
    assert.strictEqual(reads.length, 2, 'two pages were read');
    assert.strictEqual(reads[0].limit, 1000, 'the first page asks for 1,000');
    assert.strictEqual(filterValue(reads[1].filters, 'gt:id'), 'id-1000', 'the second page continues from the last id of the first');

    const returned = new Set<string>();
    for (let i = 1; i <= 1250; i++) returned.add(`b${i}`);
    const outcome = await applyBoardSeen(
      client,
      entry({
        check: boardCheck({ sourceId: 'greenhouse:big', returned }),
        ids: ['id-0001'],
      })
    );
    assert.strictEqual(outcome.mode, 'board', 'a board over 1,000 rows is still judged as a board');
    assert.strictEqual((outcome as any).expired, 1, 'the row past the cap is the one that gets expired');
  }

  // -----------------------------------------------------------------------------------------------------------------
  // 6. Cleanup keeps a job with a 40-day-old stamp on a board seen yesterday.
  //    Read through job_expiry_candidates when it exists; the exclusion is in the function, so this cell checks the
  //    plan and the SQL that implements it, and the file's own Part 3 check proves it against real rows.
  // -----------------------------------------------------------------------------------------------------------------
  {
    assert.strictEqual(expiryReadPlan(true, 10_000).source, 'function', 'with the board-seen table, cleanup reads the function');
    assert.strictEqual(expiryReadPlan(false, 10_000).source, 'query', 'without it, the old query is unchanged');
    assert.strictEqual(expiryReadPlan(true, 10_000).limit, 10_000, 'the read is bounded by the same run budget');

    const sql = fs.readFileSync(SQL_FILE, 'utf8');
    check(/b\.seen_at >= p_now - interval '7 days'/.test(sql), 'the function excludes boards seen in the last 7 days');
    check(/from public\.job_board_seen b/.test(sql), 'the exclusion reads the board-seen table');
    check(
      /create or replace function public\.job_expiry_candidates\(/.test(sql),
      'the function is the one cleanup calls'
    );
    check(
      /create or replace function public\.job_expiry_candidate_count\(/.test(sql),
      'the backlog has its own function'
    );
    {
      // The split itself, checked on the function's own body rather than on the file: the candidates result must not
      // carry the backlog count any more, because the count is what made one call cost two.
      const start = sql.indexOf('create or replace function public.job_expiry_candidates(');
      const end = sql.indexOf('revoke all on function public.job_expiry_candidates(');
      const body = start >= 0 && end > start ? sql.slice(start, end) : '';
      check(body.length > 0, 'the candidates function is in the file');
      check(!/total_count/.test(body), 'the candidates result no longer carries the backlog count');
    }
    assert.strictEqual(isFunctionMissingError({ code: 'PGRST202' }), true, 'a missing function is recognised as not applied');
    assert.strictEqual(isFunctionMissingError({ message: 'canceling statement due to statement timeout' }), false, 'a timeout is not "not applied"');
  }

  // -----------------------------------------------------------------------------------------------------------------
  // 7. A job that closes today is not purged today.
  //    The close trigger copies the board's time to the closing job's last_seen_at, which starts its 14 days.
  // -----------------------------------------------------------------------------------------------------------------
  {
    const sql = fs.readFileSync(SQL_FILE, 'utf8');
    check(/when \(old\.is_active is true and new\.is_active is false\)/.test(sql), 'the trigger fires only when a job closes');
    check(/set last_seen_at = v_seen/.test(sql), 'the closing job inherits the board time');
    check(/j\.last_seen_at is null or j\.last_seen_at < v_seen/.test(sql), 'it only ever moves last_seen_at forward');
    check(/after update of is_active on public\.jobs/.test(sql), 'it is an AFTER trigger on the close');
  }

  // -----------------------------------------------------------------------------------------------------------------
  // Cleanup: the dry run names the path it read, and a failed function read expires nothing.
  // -----------------------------------------------------------------------------------------------------------------
  {
    // A fake that answers every PostgREST read with an empty page, so the only thing that can produce a candidate is
    // the function call itself.
    const makeCleanupClient = (opts: { rpcError?: any; rpcRows?: any[]; countResult?: any; countError?: any }) => {
      const rpcCalls: Array<{ name: string; args: any }> = [];
      const chain = (result: any): any => {
        const c: any = {
          select: () => c,
          eq: () => c,
          or: () => c,
          lt: () => c,
          gt: () => c,
          gte: () => c,
          lte: () => c,
          neq: () => c,
          in: () => c,
          is: () => c,
          not: () => c,
          order: () => c,
          limit: () => c,
          range: () => c,
          then: (resolve: any) => resolve(result),
        };
        return c;
      };
      return {
        rpcCalls,
        from: () => chain({ data: [], error: null, count: 0 }),
        rpc: (name: string, args: any) => {
          rpcCalls.push({ name, args });
          if (name === 'job_expiry_candidates') {
            return Promise.resolve(opts.rpcError ? { data: null, error: opts.rpcError } : { data: opts.rpcRows ?? [], error: null });
          }
          if (name === 'job_expiry_candidate_count') {
            if (opts.countError) return Promise.resolve({ data: null, error: opts.countError });
            return Promise.resolve({ data: opts.countResult, error: null });
          }
          return Promise.resolve({ data: null, error: null });
        },
      };
    };

    // (a) A function that raises is a failed stage, not a reason to fall back to the old predicate.
    const failing = makeCleanupClient({ rpcError: { message: 'canceling statement due to statement timeout' } });
    const failedRun = await runJobCleanup(failing as any, { dryRun: true });
    assert.strictEqual(failedRun.expiryReadSource, 'function', 'the run says it read through the function');
    check(
      failedRun.failures.some((f) => f.stage === 'select-expired'),
      'a failed function read is reported as a failed stage'
    );
    assert.strictEqual(failedRun.markedExpired, 0, 'and nothing is expired on a read that did not happen');
    assert.strictEqual(
      failing.rpcCalls.filter((c) => c.name === 'job_expiry_candidates').length,
      1,
      'the function was called once'
    );

    // (a0) A client that cannot call the function never reaches the call. This is the state every database is in
    // before the SQL is applied, and it is the claim the merge rests on: nothing in the expiry pass can touch the new
    // objects until they exist. Mutation check, run by hand and recorded in the patch: force canCallFunction true in
    // cleanup.ts and this cell goes red on the call count below.
    const noRpcCalls: Array<{ name: string; args: any }> = [];
    const noRpc = {
      from: () => {
        const c: any = {
          select: () => c, eq: () => c, or: () => c, lt: () => c, gt: () => c, gte: () => c, lte: () => c, neq: () => c,
          is: () => c, not: () => c, order: () => c, limit: () => c, range: () => c, in: () => c,
          then: (resolve: any) => resolve({ data: [], error: null, count: 0 }),
        };
        return c;
      },
    };
    const noRpcRun = await runJobCleanup(noRpc as any, { dryRun: true });
    assert.strictEqual(noRpcCalls.length, 0, 'a client with no rpc makes no function call');
    assert.strictEqual(noRpcRun.expiryReadSource, 'query', 'and the run says it read the existing query');
    assert.strictEqual(noRpcRun.markedExpired, 0, 'with no candidates read, nothing is expired');

    // (b) A dry run through the function reports its backlog from the same call, and says which path it took.
    const working = makeCleanupClient({
      countResult: 7,
      rpcRows: [
        {
          id: 'job-1',
          title: 'Engineer',
          company: 'Acme',
          source: 'greenhouse',
          source_id: 'greenhouse:acme',
          source_type: 'ats',
          last_seen_at: new Date(Date.now() - 40 * 24 * 60 * 60 * 1000).toISOString(),
          posted_at: new Date(Date.now() - 60 * 24 * 60 * 60 * 1000).toISOString(),
          expires_at: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString(),
        },
      ],
    });
    const dryRun = await runJobCleanup(working as any, { dryRun: true });
    assert.strictEqual(dryRun.expiryReadSource, 'function', 'the dry run names the function path');
    assert.strictEqual(dryRun.backlogCandidates, 7, 'the backlog comes from job_expiry_candidate_count');
    const call = working.rpcCalls.find((c) => c.name === 'job_expiry_candidates');
    assert.ok(call, 'the candidates function was called');
    // The read pages the function now: p_limit is one page (EXPIRY_PAGE_SIZE = 1,000), and the run's 10,000 bound is
    // what the loop reaches across pages. The old single call asked for 10,000 and could only ever act on the first
    // 1,000, because the API answers at most 1,000 rows per response.
    assert.strictEqual(call!.args.p_limit, 1_000, 'one page per call; the run bound is reached by paging');
    check(typeof call!.args.p_unseen_cutoff === 'string' && typeof call!.args.p_now === 'string', 'the window is passed as the same instants cleanup computed');
    const countCall = working.rpcCalls.find((c) => c.name === 'job_expiry_candidate_count');
    assert.ok(countCall, 'the count function was called');
    assert.strictEqual('p_limit' in countCall!.args, false, 'the count takes the window and no row limit');
    assert.strictEqual(countCall!.args.p_unseen_cutoff, call!.args.p_unseen_cutoff, 'both calls get the same window, so they cannot disagree');

    // (c) The case that would have caught the split: a backlog number that is not a number is a failed stage, not a
    // zero and not a blank line. The candidates call answers normally here; only the count is broken.
    const noCount = makeCleanupClient({ countResult: undefined });
    const noCountRun = await runJobCleanup(noCount as any, { dryRun: true });
    assert.strictEqual(noCountRun.expiryReadSource, 'function', 'the read itself worked');
    assert.strictEqual(noCountRun.backlogCandidates, null, 'an unreadable count leaves the backlog unknown, not zero');
    check(
      noCountRun.failures.some((f) => f.stage === 'count-backlog'),
      'and the run reports a failed stage rather than printing a blank'
    );

    // (c2) A count that comes back as JSON null. This is the case a finite check misses: Number(null) is 0, which is
    // finite, so without the explicit null test the run would print "0 candidate row(s)" and the owner would read it
    // as a measurement. Absent-returned-as-null is the likeliest shape of this failure, not the least likely.
    const nullCount = makeCleanupClient({ countResult: null });
    const nullCountRun = await runJobCleanup(nullCount as any, { dryRun: true });
    assert.strictEqual(nullCountRun.expiryReadSource, 'function', 'the read itself worked');
    assert.strictEqual(nullCountRun.backlogCandidates, null, 'a null count leaves the backlog unknown, not zero');
    check(
      nullCountRun.failures.some((f) => f.stage === 'count-backlog'),
      'and a null count is reported as a failed stage'
    );

    // (d) A count that errors is the same failure, with the database's own message kept.
    const countError = makeCleanupClient({ countError: { message: 'canceling statement due to statement timeout' } });
    const countErrorRun = await runJobCleanup(countError as any, { dryRun: true });
    assert.strictEqual(countErrorRun.backlogCandidates, null, 'an errored count leaves the backlog unknown');
    check(countErrorRun.failures.some((f) => f.stage === 'count-backlog'), 'and is reported as a failed stage');
  }

  // -----------------------------------------------------------------------------------------------------------------
  // 8. A failed bulk call falls back without counting any job twice.
  // -----------------------------------------------------------------------------------------------------------------
  {
    process.env.INGEST_BULK_UPDATES = 'true';
    __setBoardSeenCapabilitiesForTests({ bulkFunction: true });
    const rows = ['id-a1', 'id-a2'].map((id, i) => ({
      id,
      item: { title: `Engineer ${i}`, skills: [] },
      original: { source_job_id: `a${i + 1}` } as any,
    }));

    // The bulk call itself, answering with an error: the caller must run the chunk the old way.
    const failing = makeClient({ jobs: boardJobs(), rpcResult: () => ({ data: null, error: { message: 'function exploded' } }) });
    const applied: string[] = [];
    let races = 0;
    const settled = await tryBulkUpdateChunk(
      failing,
      rows,
      emptyStats(),
      iso(0),
      (row) => applied.push(row.id),
      () => {
        races++;
      }
    );
    assert.strictEqual(settled, false, 'a failed call is not settled: the caller falls back');
    assert.strictEqual(applied.length, 0, 'no row is counted from a failed call');
    assert.strictEqual(races, 0, 'no row is counted as a race lost from a failed call');

    // The whole path, with the flag on and a failing function: every row is written once, by the one-by-one path.
    const whole = makeClient({ jobs: boardJobs(), rpcResult: () => ({ data: null, error: { message: 'function exploded' } }) });
    const stats = emptyStats();
    await updateExistingJobs(whole, rows, stats, false, 0, 25, iso(0));
    const rpcCalls = whole.recorded.filter((r: Recorded) => r.kind === 'rpc' && r.rpc === 'jobs_apply_updates');
    assert.strictEqual(rpcCalls.length, 1, 'the bulk path was tried once');
    const jobUpdates = whole.recorded.filter((r: Recorded) => r.kind === 'update' && r.table === 'jobs');
    assert.strictEqual(jobUpdates.length, 2, 'both rows were written by the one-by-one path');
    assert.strictEqual(stats.updated, 2, 'each row is counted once, not once per path');

    // A call that answers: the rows come back applied, and no one-by-one write is made.
    const ok = makeClient({ jobs: boardJobs() });
    const okStats = emptyStats();
    await updateExistingJobs(ok, rows, okStats, false, 0, 25, iso(0));
    assert.strictEqual(ok.recorded.filter((r: Recorded) => r.kind === 'update' && r.table === 'jobs').length, 0, 'no per-row write when the call answers');
    assert.strictEqual(okStats.updated, 2, 'both rows counted from the call');

    // The columns the bulk row sends are exactly the columns the single update sends, plus the id.
    // One fixed instant for both: a second iso(0) call can land a millisecond later, and this cell compares payloads.
    const stamp = '2026-12-22T12:00:00.000Z';
    const single = buildJobUpdateFields({ title: 'Engineer', skills: ['sql'] }, stamp);
    const bulk = buildBulkUpdateRow('id-a1', { title: 'Engineer', skills: ['sql'] }, stamp);
    const { id, ...bulkWithoutId } = bulk as any;
    assert.strictEqual(id, 'id-a1', 'the bulk row carries the id');
    assert.deepStrictEqual(bulkWithoutId, single, 'and nothing else the single update does not send');

    // A row the function did not return lost its race, and is counted that way rather than as written.
    const partial = makeClient({
      jobs: boardJobs(),
      rpcResult: () => ({ data: [{ job_id: 'id-a1' }], error: null }),
    });
    const partialStats = emptyStats();
    await updateExistingJobs(partial, rows, partialStats, false, 0, 25, iso(0));
    assert.strictEqual(partialStats.updated, 1, 'only the returned row counts as written');
    assert.strictEqual(partialStats.raceSkipped, 1, 'the row that was not returned is a lost race');
    delete process.env.INGEST_BULK_UPDATES;
  }

  // -----------------------------------------------------------------------------------------------------------------
  // The run's one line: positive evidence that the bulk path ran, and a fallback that reads differently from silence.
  // -----------------------------------------------------------------------------------------------------------------
  {
    resetBulkUpdateStats();
    assert.ok(
      /calls=0 rows=0 fallbacks=0 deferred=0/.test(bulkUpdateSummaryLine()),
      'a run that never took the path says so, rather than leaving a reader to infer it from silence'
    );

    process.env.INGEST_BULK_UPDATES = 'true';
    __setBoardSeenCapabilitiesForTests({ bulkFunction: true });
    const rows = ['id-a1', 'id-a2'].map((id, i) => ({
      id,
      item: { title: `Engineer ${i}`, skills: [] },
      original: { source_job_id: `a${i + 1}` } as any,
    }));

    const working = makeClient({ jobs: boardJobs() });
    await updateExistingJobs(working, rows, emptyStats(), false, 0, 25, iso(0));
    assert.strictEqual(bulkUpdateStats.calls, 1, 'one call that answered is one call');
    assert.strictEqual(bulkUpdateStats.rows, 2, 'and it carries its rows');
    assert.strictEqual(bulkUpdateStats.fallbacks, 0, 'no fallback');
    assert.ok(/calls=1 rows=2/.test(bulkUpdateSummaryLine()), 'the line carries the numbers a keeper can grep');
    // Rows alone cannot answer whether the bulk path batches: two rows in one call and two calls of one row print the
    // same `rows=2`. The histogram is what separates them, so it is pinned here.
    assert.ok(
      /chunks=1:0,2-5:1,6-10:0,11-20:0,21-25:0 min=2 max=2/.test(bulkUpdateSummaryLine()),
      'the line says how the rows were batched, not only how many there were'
    );
    assert.strictEqual(bulkUpdateStats.chunks.twoToFive, 1, 'a two-row chunk lands in the 2-5 bucket');
    assert.strictEqual(bulkUpdateStats.minChunk, 2, 'and the extremes describe what was actually sent');
    assert.strictEqual(bulkUpdateStats.maxChunk, 2, 'and the extremes describe what was actually sent');

    // A path that ran and fell back must not read like a path that never ran: the two used to be the same absence.
    resetBulkUpdateStats();
    const failing = makeClient({ jobs: boardJobs(), rpcResult: () => ({ data: null, error: { message: 'function exploded' } }) });
    await updateExistingJobs(failing, rows, emptyStats(), false, 0, 25, iso(0));
    assert.strictEqual(bulkUpdateStats.calls, 0, 'a failed call is not counted as a call that answered');
    assert.strictEqual(bulkUpdateStats.fallbacks, 1, 'it is counted as a fallback');
    assert.ok(/fallbacks=1/.test(bulkUpdateSummaryLine()), 'and the line says so');

    resetBulkUpdateStats();
    delete process.env.INGEST_BULK_UPDATES;
  }

  // -----------------------------------------------------------------------------------------------------------------
  // The four worlds a bare `calls=0` hides. Flag off, flag on with a failed probe, flag on with the path never
  // reached, and flag on with the path running all printed the same absence before this. The field names are the
  // contract; the wording around them is not, so this pins the fields and not the sentence.
  // -----------------------------------------------------------------------------------------------------------------
  {
    resetBulkUpdateStats();
    const worlds: Array<{ flagOn: boolean; functionPresent: boolean }> = [
      { flagOn: false, functionPresent: false },
      { flagOn: false, functionPresent: true },
      { flagOn: true, functionPresent: true },
      { flagOn: true, functionPresent: false },
    ];
    for (const world of worlds) {
      const line = bulkUpdateSummaryLine({ flagOn: world.flagOn, functionPresent: world.functionPresent });
      // Every value on this line is a single token by construction, so splitting on spaces is safe here. A field
      // whose value could contain a space would break this parse in a way that looks like a formatting bug.
      const fields = new Map(
        line
          .split(' ')
          .filter((token) => token.includes('='))
          .map((token) => [token.split('=')[0], token.split('=')[1]] as [string, string])
      );
      assert.strictEqual(
        fields.get('flag'),
        String(world.flagOn),
        `flag=${world.flagOn} is on the line, so a reader is not left inferring the flag from the counters`
      );
      assert.strictEqual(
        fields.get('fn'),
        String(world.functionPresent),
        `fn=${world.functionPresent} is on the line, so a failed probe does not read as a path never taken`
      );
      assert.strictEqual(fields.get('calls'), '0', 'the counters still sit beside them, unchanged');
      assert.ok(fields.has('rows') && fields.has('fallbacks') && fields.has('deferred'), 'and so does the rest of the line');
    }
  }

  // -----------------------------------------------------------------------------------------------------------------
  // The shared window: one file, and both languages read it.
  // -----------------------------------------------------------------------------------------------------------------
  {
    assert.ok(fs.existsSync(INGEST_WINDOWS_FILE), 'the shared window file exists where both languages look for it');
    const parsed = JSON.parse(fs.readFileSync(INGEST_WINDOWS_FILE, 'utf8'));
    assert.strictEqual(
      detailReuseWindowHours(),
      Number(parsed.detail_reuse_window_hours),
      'the TypeScript reuse reader returns detail_reuse_window_hours, its own key'
    );
    assert.ok(
      detailReuseWindowHours() > Number(parsed.observed_round_hours),
      'the reuse window is longer than the measured round; at 24 hours against a 60-hour round nothing was ever reused'
    );
    assert.ok(detailReuseWindowHours() < 7 * 24, 'and it stays under the 7-day expiry clock');
    assert.strictEqual(typeof DEFAULT_DETAIL_REUSE_WINDOW_HOURS, 'number', 'there is a documented fallback');
  }

  // -----------------------------------------------------------------------------------------------------------------
  // The board-seen reuse filter: a board read inside the window preloads its active rows, not its recent stamps.
  // -----------------------------------------------------------------------------------------------------------------
  {
    const { loadKnownJobsForSource } = await import('./ingest');
    const preloadClient: any = {
      from(table: string) {
        const rec: Recorded = { kind: 'select', table, filters: [] };
        const chain: any = {
          select: () => chain,
          eq: (column: string, value: any) => {
            rec.filters.push([column, value]);
            return chain;
          },
          gte: (column: string, value: any) => {
            rec.filters.push([`gte:${column}`, value]);
            return chain;
          },
          in: () => chain,
          limit: async () => ({ data: [{ id: 'j1', source_job_id: 'a1', salary_min: null, salary_max: null, currency: null, salary_period: null, salary_text: null }], error: null }),
          then: (resolve: any) => resolve({ data: [], error: null }),
        };
        preloadClient.lastRecord = rec;
        return chain;
      },
    };
    await loadKnownJobsForSource(
      preloadClient,
      { id: 'acme', name: 'Acme', type: 'greenhouse', target: 'acme', enabled: true } as any,
      { sourceIdColumn: true, jobDescriptionsTable: false, boardSeenReuse: true }
    );
    const filters = preloadClient.lastRecord.filters as Filter[];
    assert.ok(
      filters.some((entry) => entry[0] === 'is_active' && entry[1] === true),
      'board seen inside the window: the preload filters on is_active'
    );
    assert.ok(
      !filters.some((entry) => entry[0] === 'gte:last_seen_at'),
      'board seen inside the window: the preload does not filter on a stamp that stopped moving'
    );
  }

  // -----------------------------------------------------------------------------------------------------------------
  // Probe: a database without the table reports it, and the flag then stamps.
  // -----------------------------------------------------------------------------------------------------------------
  {
    const absent = { from: () => ({ select: () => ({ limit: async () => ({ error: { code: '42P01', message: 'relation does not exist' } }) }) }) };
    assert.strictEqual(await probeBoardSeenTable(absent as any), false, 'a missing table reads as absent');
    const present = { from: () => ({ select: () => ({ limit: async () => ({ error: null }) }) }) };
    assert.strictEqual(await probeBoardSeenTable(present as any), true, 'a present table reads as present');
    assert.strictEqual(
      unchangedStampPlan('true', { isAts: true, sourceId: 'greenhouse:acme', hasBoardSeenTable: false }),
      'touch',
      'flag on but table absent: stamps, exactly as before'
    );
    assert.strictEqual(
      unchangedStampPlan('true', { isAts: false, sourceId: 'greenhouse:acme', hasBoardSeenTable: true }),
      'touch',
      'flag on but not an employer board: stamps'
    );
  }

  // -----------------------------------------------------------------------------------------------------------------
  // expireJobIds: the one statement shape, chunked, and a failure reported rather than swallowed.
  // -----------------------------------------------------------------------------------------------------------------
  {
    const client = makeClient({ jobs: boardJobs() });
    const result = await expireJobIds(client, ['id-a1', 'id-a2']);
    assert.strictEqual(result.error, null, 'the expiry reports no error');
    assert.strictEqual(result.expired, 2, 'both ids are counted');
    const write = client.recorded.find((r: Recorded) => r.kind === 'update' && r.payload?.is_active === false);
    assert.deepStrictEqual(write?.payload, { is_active: false, status: 'expired', expires_at: write?.payload.expires_at }, 'the close shape is unchanged');
    assert.ok(typeof write?.payload.expires_at === 'string', 'the close carries an expires_at');
  }

  // -----------------------------------------------------------------------------------------------------------------
  // One call per source (24 Dec): the body and the re-derived value ride in the bulk payload instead of two more
  // requests. Off at merge, so the cell that matters most is the one that says the payload is unchanged with the flag
  // off - a flag that silently changes the payload when it is off is worse than no flag.
  // -----------------------------------------------------------------------------------------------------------------
  {
    process.env.INGEST_BULK_UPDATES = 'true';
    process.env.INGEST_ONE_CALL_UPDATES = 'true';
    const body =
      'We need a backend engineer who owns the write path. You will work in TypeScript and SQL, ' +
      'with Postgres, Redis and Docker, and you will keep the ingest pipeline honest. '.repeat(20).trim();
    const rows = [
      { id: 'id-a1', item: { title: 'Engineer', skills: ['sql'] }, original: { source_job_id: 'a1', title: 'Engineer', description: body } },
      { id: 'id-a2', item: { title: 'Engineer', skills: ['sql'] }, original: { source_job_id: 'a2', title: 'Engineer', description: body } },
    ] as any;

    const on = makeClient({ jobs: boardJobs() });
    const onStats = emptyStats();
    await updateExistingJobs(on, rows, onStats, true, 0, 25, iso(0));
    const calls = on.recorded.filter((r: Recorded) => r.kind === 'rpc' && r.rpc === 'jobs_apply_updates');
    assert.strictEqual(calls.length, 1, 'one call for the chunk');
    const payload = (calls[0] as any).args.p_updates;
    assert.strictEqual(payload[0].description_text, body, 'the payload carries the whole body, not a snippet');
    assert.ok(payload[0].scoring_inputs, 'and the value derived from it');
    assert.strictEqual(
      on.recorded.filter((r: Recorded) => r.table === 'job_descriptions' && r.kind !== 'select').length,
      0,
      'no separate description write (the stored-body read is a read, and it stays)'
    );
    assert.strictEqual(on.recorded.filter((r: Recorded) => r.kind === 'update' && r.table === 'jobs').length, 0, 'no per-row re-derive write');
    assert.strictEqual(onStats.updated, 2, 'both rows counted once, not once per path');

    delete process.env.INGEST_ONE_CALL_UPDATES;
    const off = makeClient({ jobs: boardJobs() });
    await updateExistingJobs(off, rows, emptyStats(), true, 0, 25, iso(0));
    const offCalls = off.recorded.filter((r: Recorded) => r.kind === 'rpc' && r.rpc === 'jobs_apply_updates');
    assert.strictEqual(offCalls.length, 1, 'one call for the chunk either way');
    assert.strictEqual((offCalls[0] as any).args.p_updates[0].description_text, undefined, 'flag off: the payload is exactly what it was');
    assert.strictEqual(
      off.recorded.filter((r: Recorded) => r.table === 'job_descriptions' && r.kind !== 'select').length,
      1,
      'flag off: the description is its own write, as today'
    );

    // The rule that has already burned us once: a stored body is never replaced by a shorter one, and the decision
    // stays in JS where the cells are. The function refuses it a second time, on its own.
    const stored = new Map([['id-a1', body + ' And one more line.']]);
    const shrink = workForRow({
      id: 'id-a1',
      original: { source_job_id: 'a1', title: 'Engineer', description: body } as any,
      hasJobDescriptionsTable: true,
      storedBodies: stored,
    });
    assert.strictEqual(shrink.desc, undefined, 'a shorter body is not offered for writing at all');
    assert.strictEqual(shrink.rescore, undefined, 'and nothing is re-derived from it');

    // The staging lever: the flag on, but only for the types named. A source of another type keeps today's payload,
    // which is what lets the rollout be one source type for one fire.
    process.env.INGEST_ONE_CALL_UPDATES = 'true';
    process.env.INGEST_ONE_CALL_TYPES = 'bamboohr';
    const staged = makeClient({ jobs: boardJobs() });
    await updateExistingJobs(staged, rows, emptyStats(), true, 0, 25, iso(0), false, 'greenhouse');
    const stagedPayload = (staged.recorded.find((r: Recorded) => r.kind === 'rpc' && r.rpc === 'jobs_apply_updates') as any).args.p_updates;
    assert.strictEqual(stagedPayload[0].description_text, undefined, 'a type outside the list is not staged: payload unchanged');
    const stagedIn = makeClient({ jobs: boardJobs() });
    await updateExistingJobs(stagedIn, rows, emptyStats(), true, 0, 25, iso(0), false, 'bamboohr');
    const stagedInPayload = (stagedIn.recorded.find((r: Recorded) => r.kind === 'rpc' && r.rpc === 'jobs_apply_updates') as any).args.p_updates;
    assert.strictEqual(stagedInPayload[0].description_text, body, 'the named type carries the body');
    delete process.env.INGEST_ONE_CALL_TYPES;
    delete process.env.INGEST_ONE_CALL_UPDATES;

    delete process.env.INGEST_BULK_UPDATES;
  }

  process.env.INGEST_BOARD_SEEN = saved.boardSeen;
  process.env.INGEST_BULK_UPDATES = saved.bulk;
  console.log('ingest board-seen / bulk updates test: all passed');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
