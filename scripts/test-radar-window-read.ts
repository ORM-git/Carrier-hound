/**
 * Radar aggregate read: a time-window cursor, not OFFSET paging.
 *
 * The rebuild used to read 632k rows in 1,000-row OFFSET pages. jobs_public filters on
 * `is_active = true OR status = 'active'`, which no single index satisfies, so each page scanned the table from the
 * start: 0.80s at offset 0, 9.75s at offset 640,000, and over the authenticator role's 15s statement_timeout once five
 * pages were in flight. The rebuild has been failing on that since 2026-12-07.
 *
 * Run: npx tsx scripts/test-radar-window-read.ts
 */
import { fetchAllActiveJobs, radarWindows } from '../src/lib/jobs/radarAggregate';

let passed = 0;
let failed = 0;
function check(name: string, cond: boolean) {
  if (cond) {
    passed++;
    console.log(`PASS ${name}`);
  } else {
    failed++;
    console.log(`FAIL ${name}`);
  }
}

type Row = { id: string; created_at: string; company: string; title: string; location: string; country_code: string; remote_scope: string; remote_eligibility: string; verified: boolean };

/** Minimal stand-in for the supabase-js query builder, over an in-memory table. Records what each query asked for. */
function fakeClient(rows: Row[]) {
  const seen: { kind: 'bounds' | 'page'; gte?: string; lt?: string; gt?: string; orderAsc?: boolean; limit?: number; offsetUsed: boolean }[] = [];

  function builder(initialKind: 'bounds' | 'page') {
    let kind = initialKind;
    const f: any = { gte: undefined, lt: undefined, gt: undefined, orderAsc: undefined, limit: undefined, offsetUsed: false };
    const api: any = {
      select: (cols: string) => { if (cols === 'created_at') kind = 'bounds'; return api; },
      or: () => api,
      eq: () => api,
      gte: (col: string, v: string) => { f.gte = v; return api; },
      lt: (col: string, v: string) => { f.lt = v; return api; },
      gt: (col: string, v: string) => { f.gt = v; return api; },
      lte: () => api,
      order: (_col: string, opts?: { ascending?: boolean }) => { f.orderAsc = opts?.ascending !== false; return api; },
      limit: (n: number) => { f.limit = n; return api; },
      range: () => { f.offsetUsed = true; return api; },
      maybeSingle: async () => ({ data: null, error: null }),
      then: (resolve: any, reject: any) => {
        seen.push({ kind, ...f });
        let out = rows;
        if (f.gte) out = out.filter((r) => r.created_at >= f.gte);
        if (f.lt) out = out.filter((r) => r.created_at < f.lt);
        if (f.gt) out = out.filter((r) => r.id > f.gt);
        out = [...out].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
        if (f.orderAsc === false) out = out.reverse();
        if (f.limit) out = out.slice(0, f.limit);
        return Promise.resolve({ data: out, error: null }).then(resolve, reject);
      },
    };
    return api;
  }

  return { seen, client: { from: () => builder('page') } };
}

function rowAt(id: string, iso: string): Row {
  return { id, created_at: iso, company: 'Verified Employer', title: 'T', location: 'Pune, IN', country_code: 'IN', remote_scope: 'onsite', remote_eligibility: 'onsite', verified: false };
}

async function main() {
  // 1. Windows are half-open and cover the range exactly once.
  const from = Date.parse('2026-12-01T00:00:00Z');
  const to = Date.parse('2026-12-01T13:00:00Z');
  const w = radarWindows(from, to);
  check('a 13 hour range makes three 6 hour windows', w.length === 3);
  check('windows are half-open and contiguous', w[0].to === w[1].from && w[1].to === w[2].from);
  check('the last window ends at the range end', w[2].to === new Date(to).toISOString());
  check('a range shorter than one window is one window', radarWindows(from, from + 1000).length === 1);

  // 2. Every row is read exactly once, across windows, with no offset anywhere.
  const rows: Row[] = [];
  for (let i = 0; i < 2500; i++) {
    const t = from + i * 15_000; // spans 10.4 hours, so it crosses the 6 hour window boundary
    rows.push(rowAt(`id-${String(i).padStart(5, '0')}`, new Date(t).toISOString()));
  }
  const { client, seen } = fakeClient(rows);
  const result = await fetchAllActiveJobs(client, { nowMs: to, windowMs: 6 * 60 * 60 * 1000 });
  check('every row comes back', result.jobs.length === rows.length);
  check('no row is duplicated', new Set(result.jobs.map((j) => j.id)).size === rows.length);
  check('no query uses an offset range', seen.every((q) => !q.offsetUsed));
  check('no page asks for more than the page size', seen.filter((q) => q.kind === 'page').every((q) => (q.limit ?? 0) <= 1000));
  check('pages are ordered by id ascending', seen.filter((q) => q.kind === 'page').every((q) => q.orderAsc !== false));
  check('a window larger than one page is paged', seen.filter((q) => q.kind === 'page' && q.gt !== undefined).length > 0);
  check('the header total comes from the rows, not a count query', result.totalActive === null);

  // 3. An empty board is empty, not an error.
  const empty = fakeClient([]);
  const none = await fetchAllActiveJobs(empty.client, { nowMs: to });
  check('an empty table returns no jobs and no windows', none.jobs.length === 0 && none.totalActive === null);

  // 4. A page error is loud, and says which window it was.
  const broken = {
    from: () => {
      const api: any = {
        select: () => api,
        or: () => api,
        eq: () => api,
        gte: () => api,
        lt: () => api,
        gt: () => api,
        lte: () => api,
        order: () => api,
        limit: () => api,
        then: (resolve: any) => resolve({ data: null, error: { message: 'canceling statement due to statement timeout' } }),
      };
      return api;
    },
  };
  let message = '';
  try {
    await fetchAllActiveJobs(broken);
  } catch (e: any) {
    message = String(e?.message || e);
  }
  check('a failed page throws', message.length > 0);
  check('a failed page names the read', /radar time (bounds|range)|jobs window/.test(message));

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
