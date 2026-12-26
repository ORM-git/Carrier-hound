/**
 * The resumable per-board cursor (26 Dec 2026), driven through the real SuccessFactors adapter, the real evidence
 * builder and the real close path. Each cell names the behaviour it pins.
 *
 *   npx tsx scripts/test-board-cursor.ts
 */
import assert from 'node:assert';
import { SuccessFactorsAdapter } from './adapters/successfactors';
import type { FetchContext } from './adapters/types';
import { expireDisappeared, listingIsPartial, prepareFetchContext, recordCursorVisit, type DisappearanceCheck } from './ingest';
import { buildSourceRunEvidence } from '../src/lib/ingestion/sourceRunEvidence';
import { closeAllowedByVerdict } from '../src/lib/ingestion/expiryGate';
import { verdictForEvidence } from '../src/lib/ingestion/readAcceptance';
import { nextCursorRow, planCursorVisit, stitchedPassVerdict, cursorPagesFromEnv, __resetBoardCursorProbeForTests, type BoardCursorRow } from '../src/lib/ingestion/boardCursor';

const HOST = 'jobs.cursor.example';
let board: string[] = [];
const PAGE = 2;
const pageHtml = (start: number) => {
  const ids = board.slice(start, start + PAGE);
  const rows = ids.map((id) => `<tr class="data-row"><td class="colTitle"><a href="/job/X-${id}/${id}/" class="jobTitle-link">Job ${id}</a></td></tr>`).join('');
  return `<html><body>Results <b>${start + 1} - ${start + ids.length}</b> of <b>${board.length}</b><table><tbody>${rows}</tbody></table></body></html>`;
};
const requested: number[] = [];
globalThis.fetch = (async (input: any) => {
  const u = String(input);
  if (u.endsWith('/robots.txt')) return new Response('User-agent: *\nDisallow: /talentcommunity/\n', { status: 200 });
  const m = u.match(/^https:\/\/jobs\.cursor\.example\/search\/\?q=&startrow=(\d+)$/);
  if (m) { requested.push(Number(m[1])); return new Response(pageHtml(Number(m[1])), { status: 200 }); }
  return new Response('not mocked', { status: 404 });
}) as any;

const src = { id: 'x', name: 'Cursor Co (SuccessFactors)', type: 'successfactors' as any, target: HOST, enabled: false } as any;
const KEY = { source_type: 'successfactors', board: HOST };
const ids = (n: number, from = 0) => Array.from({ length: n }, (_, i) => String(1000 + from + i));
let pass = 0;
const ok = (c: boolean, m: string) => { assert.ok(c, m); pass++; };

async function visit(cursor?: FetchContext['cursor']) {
  const ctx: FetchContext = { report: { pages: [], reportedTotal: null }, cursor };
  const adapter = new SuccessFactorsAdapter();
  adapter.maxDetailFetchesPerBoard = 0;
  requested.length = 0;
  const log = console.log; console.log = () => {};
  let jobs: any[];
  try { jobs = await adapter.fetchJobs(src, ctx); } finally { console.log = log; }
  const evidence = buildSourceRunEvidence({
    source: 'successfactors', board: HOST, startedAt: '2026-12-26T00:00:00Z', finishedAt: '2026-12-26T00:01:00Z',
    outcome: { ok: true, fetched: jobs.length, mapped: jobs.length }, report: ctx.report,
  });
  return { ctx, jobs, evidence, pages: requested.slice() };
}

// The real close path, on a board whose stored rows include one the visit did not return.
async function closesOn(verdict: any, returned: string[], stored: string[]): Promise<number> {
  const rows = stored.map((k) => ({ id: `id-${k}`, source_id: 'successfactors:jobs.cursor.example', source_job_id: k, is_active: true }));
  const client: any = {
    from() {
      const preds: Array<(r: any) => boolean> = [];
      const chain: any = {
        select: () => chain,
        eq: (c: string, v: any) => (preds.push((r) => r[c] === v), chain),
        in: (c: string, vs: any[]) => (preds.push((r) => vs.includes(r[c])), chain),
        then: (resolve: any) => resolve({ data: rows.filter((r) => preds.every((p) => p(r))).map((r) => ({ ...r })), error: null }),
        update: (payload: any) => ({ in: (_c: string, list: string[]) => ({ then: (resolve: any) => { for (const r of rows) if (list.includes(r.id)) Object.assign(r, payload); resolve({ data: [], error: null }); } }) }),
      };
      return chain;
    },
  };
  const check: DisappearanceCheck = {
    sourceId: 'successfactors:jobs.cursor.example', atsType: 'successfactors', target: HOST, companyName: 'Cursor Co', companyId: 'c1',
    returned: new Set(returned), skipReason: null, closeVerdict: verdict,
  } as any;
  const log = console.log; console.log = () => {};
  try { await expireDisappeared(client, [check]); } finally { console.log = log; }
  return rows.filter((r) => r.is_active === false).length;
}

(async () => {
  const T0 = '2026-12-26T00:00:00.000Z';
  const at = (h: number) => new Date(Date.parse(T0) + h * 3600_000).toISOString();

  // 1. A board that fits in one visit (lupin) behaves exactly as without a cursor.
  board = ids(4);
  const plain = await visit();
  const small = await visit(planCursorVisit(null, 3));
  ok(plain.evidence.completeness.complete && plain.evidence.completeness.reason === 'all_pages_ok_total_matches', 'baseline: a whole read is complete');
  ok(JSON.stringify(small.evidence.completeness) === JSON.stringify(plain.evidence.completeness), 'one-visit board: the same verdict as without a cursor');
  ok(JSON.stringify(small.jobs.map((j) => j.source_url)) === JSON.stringify(plain.jobs.map((j) => j.source_url)), 'one-visit board: the same jobs');
  ok(!small.ctx.partialListing && small.ctx.report!.cursor!.partial === false && small.ctx.report!.cursor!.nextStartrow === null, 'one-visit board: not partial, ends the pass');
  ok(nextCursorRow(null, KEY, small.ctx.report!.cursor!, T0, T0).passVerdict === null, 'one-visit board: no stitched verdict, its own evidence judges it');
  ok(plain.ctx.report!.cursor === undefined, 'no cursor: the report carries none');

  // 2. A mid-board visit closes nothing.
  board = ids(14);
  const v1 = await visit(planCursorVisit(null, 3));
  ok(JSON.stringify(v1.pages) === '[0,2,4]', `visit 1 reads three pages from the top (got ${v1.pages})`);
  ok(v1.evidence.completeness.reason === 'cursor_partial' && !v1.evidence.completeness.complete, `visit 1 is cursor_partial (got ${v1.evidence.completeness.reason})`);
  ok(!closeAllowedByVerdict(v1.evidence.completeness), 'cursor_partial does not allow a close');
  ok(verdictForEvidence(v1.evidence) === 'unproven', 'readAcceptance reads it as unproven, so it shields');
  ok(listingIsPartial(v1.ctx), 'the disappearance check sees a partial listing too');
  ok((await closesOn(v1.evidence.completeness, v1.jobs.map((j) => j.source_url.match(/\/(\d+)\/$/)![1]), board)) === 0, 'the close path closes none of the 8 rows the slice did not list');
  const r1 = nextCursorRow(null, KEY, v1.ctx.report!.cursor!, T0, at(0.1));
  ok(r1.row.next_startrow === 6 && r1.row.last_page_startrow === 4 && JSON.stringify(r1.row.last_page_ids) === JSON.stringify(ids(2, 4)), 'cursor saved at 6, last page 4 kept for the stitch');

  // 3. The cursor resumes where it stopped, re-reading the boundary page first.
  const plan2 = planCursorVisit(r1.row, 3);
  ok(plan2.startrow === 6 && plan2.boundary?.startrow === 4, 'visit 2 plans from 6 with the boundary at 4');
  const v2 = await visit(plan2);
  ok(JSON.stringify(v2.pages) === '[4,6,8]', `visit 2 re-reads 4, then 6 and 8 (got ${v2.pages})`);
  ok(v2.ctx.report!.cursor!.boundaryMatched === true, 'the boundary matched');
  ok(v2.evidence.completeness.reason === 'cursor_partial' && (await closesOn(v2.evidence.completeness, [], board)) === 0, 'a resumed visit closes nothing either');
  const r2 = nextCursorRow(r1.row, KEY, v2.ctx.report!.cursor!, at(1), at(1.1));
  ok(r2.row.next_startrow === 10 && r2.row.pass_visits === 2 && r2.row.pass_started_at === T0, 'cursor at 10, two visits, pass start kept');

  // 4. It wraps at the end, and a matched, fresh stitched pass is complete - recorded, not handed to the close path.
  const v3 = await visit(planCursorVisit(r2.row, 3));
  ok(JSON.stringify(v3.pages) === '[8,10,12]' && v3.ctx.report!.cursor!.nextStartrow === null, `visit 3 reaches the end (got ${v3.pages})`);
  ok(v3.evidence.completeness.reason === 'cursor_partial', 'even the visit that ends the pass is a slice for the close path');
  const r3 = nextCursorRow(r2.row, KEY, v3.ctx.report!.cursor!, at(2), at(2.1));
  ok(r3.passVerdict?.complete === true && r3.passVerdict.reason === 'stitched_whole', 'stitched pass, every boundary matched, inside the window: complete');
  ok(r3.row.next_startrow === 0 && r3.row.pass_started_at === null && r3.row.last_pass_verdict === 'stitched_whole', 'the cursor wraps to the top');
  const p4 = planCursorVisit(r3.row, 3);
  ok(p4.startrow === 0 && p4.boundary === null, 'the next visit starts a new pass at 0 with no boundary');
  ok(planCursorVisit({ ...r2.row, next_startrow: 0 }, 3).boundary === null, 'a row at offset 0 starts a new pass even if it still holds a last page');

  // 5. One shifted boundary makes the pass partial: a row removed ahead of the cursor slides an unread row back.
  board = ids(14);
  const s1 = await visit(planCursorVisit(null, 3));
  const sr1 = nextCursorRow(null, KEY, s1.ctx.report!.cursor!, T0, at(0.1));
  board = board.filter((id) => id !== '1001'); // removed from an already-read page: 1006 slides to offset 5, unread
  const s2 = await visit(planCursorVisit(sr1.row, 3));
  ok(s2.ctx.report!.cursor!.boundaryMatched === false, 'the boundary re-read sees the shift');
  const sr2 = nextCursorRow(sr1.row, KEY, s2.ctx.report!.cursor!, at(1), at(1.1));
  ok(sr2.row.pass_boundaries_ok === false, 'the pass remembers the shift');
  const s3 = await visit(planCursorVisit(sr2.row, 3));
  const sr3 = nextCursorRow(sr2.row, KEY, s3.ctx.report!.cursor!, at(2), at(2.1));
  ok(sr3.passVerdict?.complete === false && sr3.passVerdict.reason === 'stitched_boundary_shift', 'one shifted boundary: the stitched pass is partial');
  ok((await closesOn(s3.evidence.completeness, [], board)) === 0, 'and nothing closes');

  // 6. A resumed visit with no boundary to re-read proves no stitch; a pass past the window is stale; an open pass is open.
  const noBoundary = { ...r1.row, last_page_ids: null, last_page_startrow: null } as BoardCursorRow;
  board = ids(14);
  const nb = await visit(planCursorVisit(noBoundary, 5));
  ok(nb.ctx.report!.cursor!.boundaryMatched === null, 'no boundary: nothing to compare');
  ok(nextCursorRow(noBoundary, KEY, nb.ctx.report!.cursor!, at(1), at(1.1)).passVerdict?.reason === 'stitched_boundary_shift', 'a resumed visit without a boundary fails the stitch');
  ok(stitchedPassVerdict({ passStartedAtMs: Date.parse(T0), reachedEnd: true, boundariesOk: true, nowMs: Date.parse(at(25)) }).reason === 'stitched_stale', 'past 24 hours: stale, not complete');
  ok(stitchedPassVerdict({ passStartedAtMs: Date.parse(T0), reachedEnd: false, boundariesOk: true, nowMs: Date.parse(at(1)) }).reason === 'stitched_open', 'no end reached: open');

  // 7. Wiring: off unless INGEST_BOARD_CURSOR_PAGES is a positive whole number; a missing table reads the board whole.
  for (const bad of [undefined, '', '0', '-3', 'abc', '2.5']) ok(cursorPagesFromEnv(bad as any) === null, `${JSON.stringify(bad)} leaves cursors off`);
  ok(cursorPagesFromEnv('10') === 10, '10 turns cursors on at 10 pages');
  const upserts: any[] = [];
  const fakeDb = (mode: 'row' | 'missing') => ({
    from: (t: string) => {
      if (t !== 'board_read_cursor') return { select: () => ({ eq: () => ({ then: (r: any) => r({ data: [], error: null }) }) }) };
      const q: any = { select: () => q, eq: () => q, maybeSingle: async () => (mode === 'missing' ? { data: null, error: { message: 'relation does not exist' } } : { data: r1.row, error: null }), upsert: async (row: any) => (upserts.push(row), { error: null }) };
      return q;
    },
  }) as any;
  const stats: any = { warnings: 0 };
  delete process.env.INGEST_BOARD_CURSOR_PAGES;
  __resetBoardCursorProbeForTests();
  ok((await prepareFetchContext(new SuccessFactorsAdapter(), fakeDb('row'), src, stats)).cursor === undefined, 'variable unset: no cursor');
  process.env.INGEST_BOARD_CURSOR_PAGES = '3';
  __resetBoardCursorProbeForTests();
  const wired = await prepareFetchContext({ supportsCursor: true }, fakeDb('row'), src, stats);
  ok(wired.cursor?.startrow === 6 && wired.cursor.boundary?.startrow === 4 && wired.cursor.pageBudget === 3, 'variable set: the saved row plans the visit');
  ok((await prepareFetchContext({}, fakeDb('row'), src, stats)).cursor === undefined, 'an adapter that cannot resume gets no cursor');
  __resetBoardCursorProbeForTests();
  ok((await prepareFetchContext({ supportsCursor: true }, fakeDb('missing'), src, stats)).cursor === undefined, 'cursor table missing: the board is read whole');
  wired.report!.cursor = { startrow: 6, nextStartrow: 10, lastPage: { startrow: 8, ids: ids(2, 8) }, boundaryMatched: true, partial: true };
  await recordCursorVisit(fakeDb('row'), src, wired, at(1), at(1.1));
  ok(upserts.length === 1 && upserts[0].next_startrow === 10 && upserts[0].source_type === 'successfactors' && upserts[0].board === HOST, 'the visit writes the next position');
  delete process.env.INGEST_BOARD_CURSOR_PAGES;

  console.log(`board cursor: ${pass} passed, 0 failed`);
})().catch((e) => { console.error(e); process.exit(1); });
