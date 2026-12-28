import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The expiry read's cursor.
 *
 * The read used to be one .limit(1000) with no cursor. About 92% of the candidate set is rows the open-board
 * exemption preserves, so a run examined 1,000 rows, preserved most of them, expired a handful, and the next
 * run read the same 1,000 again. A keyset cursor on (last_seen_at, id) is what makes the window move, and since
 * 23 Dec that order is also what decides which rows a bounded run reaches: the least-recently-seen rows come first,
 * and those are the rows the board guard does not preserve. Ordered by posted_at the head was the oldest postings,
 * which is where the live evergreen board rows live, so a run spent its whole budget on rows it would preserve.
 */

type Row = Record<string, any>;

const DAY = 24 * 60 * 60 * 1000;
const daysAgo = (days: number, now: number) => new Date(now - days * DAY).toISOString();

async function loadCleanup() {
  vi.resetModules();
  // Non-literal path, as the other cleanup tests do: run the real module without pulling scripts/** into
  // the app type-check.
  const path = "../../../scripts/cleanup";
  return (await import(/* @vite-ignore */ path)) as any;
}

/**
 * Enough of PostgREST to run the real filter strings cleanup builds: or(...) with nested and(...), method
 * filters, ordering and a limit. It evaluates the same way the database would rather than pattern-matching
 * on what the code was expected to send, so a wrong filter fails the test.
 */
/**
 * The function cleanup calls when the client has an rpc: public.job_expiry_candidates.
 *
 * It answers with the shape the real function returns - the candidate rows, and no count (the backlog has its own
 * function since 23 Dec) - and applies the same
 * predicate, so a cell can drive the new read instead of only the query it replaced. The single source for that
 * predicate is the function's own body in docs/proposed/20261222_job_board_seen_and_bulk_updates.NOT_APPLIED.sql;
 * this is a fake's reading of it, and it has to move when that does.
 */
function expiryCandidatesFromFixture(rows: Row[], args: any) {
  const nowIso = String(args?.p_now ?? '');
  const unseen = String(args?.p_unseen_cutoff ?? '');
  const postedCutoff = String(args?.p_posted_cutoff ?? '');
  const floor = String(args?.p_usable_floor ?? '');
  const skipUnseen = Boolean(args?.p_skip_unseen);
  const matched = rows.filter((r) => {
    if (r.is_active === false) return false;
    if (r.expires_at && r.expires_at < nowIso) return true;
    if (!skipUnseen && r.last_seen_at && r.last_seen_at < unseen) return true;
    if (r.posted_at && r.posted_at < postedCutoff && r.posted_at >= floor) return true;
    return false;
  });
  matched.sort((a, b) => {
    const ap = a.last_seen_at ?? null; // nulls first, as the function orders them since 23 Dec
    const bp = b.last_seen_at ?? null;
    if (ap === bp) return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    if (ap === null) return -1;
    if (bp === null) return 1;
    return ap < bp ? -1 : 1;
  });
  // Two phases, the same as the function: the never-seen rows first, then the dated ones, and p_nulls_done says which
  // phase this call is in. Without it the fixture answered every call with the same rows, the drain paged to its own
  // bound, and a cell that counted calls was counting a fake that never advanced.
  const nullsDone = Boolean(args?.p_nulls_done);
  const afterLastSeenAt = args?.p_after_last_seen_at ?? null;
  const afterId = args?.p_after_id ?? null;
  const phase = nullsDone
    ? matched.filter((r) => {
        if (r.last_seen_at === null || r.last_seen_at === undefined) return false;
        if (afterLastSeenAt === null) return true;
        if (r.last_seen_at > afterLastSeenAt) return true;
        return r.last_seen_at === afterLastSeenAt && r.id > afterId;
      })
    : matched.filter((r) => (r.last_seen_at ?? null) === null && (afterId === null || r.id > afterId));
  const page = phase.slice(0, Number(args?.p_limit ?? phase.length));
  return { data: page, error: null };
}

function fakeDb(rows: Row[], opts: { withRpc?: boolean } = {}) {
  const reads: { or: string[]; method: [string, string, any][]; limit: number | null }[] = [];
  const rpcCalls: Array<{ name: string; args: any }> = [];

  function matches(row: Row, term: string): boolean {
    const inner = /^and\((.*)\)$/.exec(term);
    if (inner) return splitTop(inner[1]).every((t) => matches(row, t));
    const m = /^([a-z_]+)\.(lt|lte|gt|gte|eq|is)\.(.*)$/.exec(term);
    if (!m) throw new Error(`fakeDb cannot parse filter term: ${term}`);
    const [, col, op, raw] = m;
    const value = row[col] ?? null;
    if (op === 'is') return raw === 'null' ? value === null : value === raw;
    if (value === null) return false;
    if (op === 'eq') return value === raw;
    if (op === 'lt') return value < raw;
    if (op === 'lte') return value <= raw;
    if (op === 'gt') return value > raw;
    return value >= raw;
  }

  function splitTop(s: string): string[] {
    const out: string[] = [];
    let depth = 0;
    let start = 0;
    for (let i = 0; i < s.length; i++) {
      if (s[i] === '(') depth++;
      else if (s[i] === ')') depth--;
      else if (s[i] === ',' && depth === 0) {
        out.push(s.slice(start, i));
        start = i + 1;
      }
    }
    out.push(s.slice(start));
    return out;
  }

  function builder() {
    const rec: { or: string[]; method: [string, string, any][]; limit: number | null; order: [string, any][] } = {
      or: [],
      method: [],
      limit: null,
      order: [],
    };
    const q: any = {
      select: () => q,
      eq: (col: string, val: any) => {
        rec.method.push(['eq', col, val]);
        return q;
      },
      or: (filter: string) => {
        rec.or.push(filter);
        return q;
      },
      order: (col: string, opts: any) => {
        rec.order.push([col, opts]);
        return q;
      },
      is: (col: string, val: any) => {
        rec.method.push(['is', col, val]);
        return q;
      },
      gt: (col: string, val: any) => {
        rec.method.push(['gt', col, val]);
        return q;
      },
      lt: (col: string, val: any) => {
        rec.method.push(['lt', col, val]);
        return q;
      },
      limit: async (n: number) => {
        rec.limit = n;
        reads.push(rec);
        const selected = rows
          .filter((r) => rec.or.every((filter) => splitTop(filter).some((term) => matches(r, term))))
          .filter((r) => rec.method.every(([op, col, val]) => (op === 'eq' ? r[col] === val : op === 'is' ? (r[col] ?? null) === val : r[col] > val)))
          // The order the code asked for, evaluated the way the database would: nulls first or last per the request,
          // and the tie broken by the next order() call. A fake that hardcodes one column cannot tell a correct
          // order from a wrong one, which is how three cells here kept passing over a changed order.
          .sort((a, b) => {
            for (const [col, opts] of rec.order) {
              const av = a[col] ?? null;
              const bv = b[col] ?? null;
              if (av === bv) continue;
              if (av === null) return opts?.nullsFirst ? -1 : 1;
              if (bv === null) return opts?.nullsFirst ? 1 : -1;
              const cmp = av < bv ? -1 : 1;
              return opts?.ascending === false ? -cmp : cmp;
            }
            return 0;
          })
          .slice(0, n);
        return { data: selected, error: null };
      },
      update: () => q,
      in: async () => ({ error: null }),
      delete: () => q,
      range: async () => ({ data: [], error: null }),
    };
    return q;
  }

  const client: any = { from: () => builder() };
  if (opts.withRpc) {
    client.rpc = async (name: string, args: any) => {
      rpcCalls.push({ name, args });
      if (name === 'job_expiry_candidates') return expiryCandidatesFromFixture(rows, args);
      return { data: null, error: null };
    };
  }
  return { client, reads, rpcCalls };
}

describe("the expiry read moves through its candidate set", () => {
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  it("spends a bounded run on the least-recently-seen rows, which are the ones that can leave the set", async () => {
    const { runJobCleanup } = await loadCleanup();
    const now = Date.now();

    // The shape of the real set: 10,000 live board jobs the guard preserves (posted 60 days ago, seen yesterday) and
    // 500 genuinely stale ones behind them (posted 59 days ago, seen 40 days ago), with the preserved block larger
    // than the run's bound so one read cannot cover the set.
    //
    // What this cell tests, and what it does not. It drives the fake client, which sorts by the field the client asks
    // for, so it cannot see the migration's ORDER BY at all: revert that ORDER BY and this cell still passes. What it
    // pins is that the client asks for the order it intends, continues each page from the last row the previous one
    // examined, and stops at its own bound instead of calling the set ended. The SQL order is proved by the ORDER BY
    // pin below, which reads the migration, and by the four cells in cleanupExpiryOrder.test.ts, which run the two
    // function bodies.
    const rows: Row[] = [
      ...Array.from({ length: 10_000 }, (_, i) => ({
        id: `a-preserved-${String(i).padStart(4, '0')}`,
        is_active: true,
        title: `Role ${i}`,
        company: 'Acme',
        source: 'greenhouse',
        source_type: 'ats',
        posted_at: daysAgo(60, now),
        last_seen_at: daysAgo(1, now),
        expires_at: null,
      })),
      ...Array.from({ length: 500 }, (_, i) => ({
        id: `b-stale-${String(i).padStart(4, '0')}`,
        is_active: true,
        title: `Old role ${i}`,
        company: 'Elsewhere',
        source: 'wpjobs',
        source_type: 'direct',
        posted_at: daysAgo(59, now),
        last_seen_at: daysAgo(40, now),
        expires_at: null,
      })),
    ];

    const { client, reads } = fakeDb(rows);
    const result = await runJobCleanup(client, {});

    // 500 stale rows sit ahead of the preserved block in the order the client asks for, so the run reaches them.
    expect(result.markedExpired).toBe(500);
    // Ten expiry pages, which is the run's bound at the page size, and every page after the first continues from the
    // last row the previous one examined rather than starting over.
    const expiryReads = reads.filter((r) => r.or.some((o) => o.includes('and(posted_at.lt.')));
    expect(expiryReads.length).toBe(10);
    expect(expiryReads[1].or.length).toBe(2);
    expect(expiryReads[1].or[1]).toContain('last_seen_at.gt.');
  });

  it("reads the same candidate set through job_expiry_candidates, and expires the same rows", async () => {
    const { runJobCleanup } = await loadCleanup();
    const now = Date.now();

    // The same shape as the cursor cell above: a full page of live board jobs the exemption preserves, then the rows
    // that should expire. Through the function there is no cursor to get past, because the function returns the set
    // in one call - so what this cell pins is that the new read describes the same set and ends in the same 500.
    const rows: Row[] = [
      ...Array.from({ length: 1000 }, (_, i) => ({
        id: `a-preserved-${String(i).padStart(4, '0')}`,
        is_active: true,
        title: `Role ${i}`,
        company: 'Acme',
        source: 'greenhouse',
        source_type: 'ats',
        posted_at: daysAgo(60, now),
        last_seen_at: daysAgo(1, now),
        expires_at: null,
      })),
      ...Array.from({ length: 500 }, (_, i) => ({
        id: `b-expire-${String(i).padStart(4, '0')}`,
        is_active: true,
        title: `Old role ${i}`,
        company: 'Elsewhere',
        source: 'wpjobs',
        source_type: 'direct',
        posted_at: daysAgo(59, now),
        last_seen_at: daysAgo(1, now),
        expires_at: null,
      })),
    ];

    const { client, reads, rpcCalls } = fakeDb(rows, { withRpc: true });
    const result = await runJobCleanup(client, {});

    expect(result.expiryReadSource).toBe('function');
    // Three calls: the never-seen phase is asked first and this corpus has none, so it comes back empty and hands
    // over; then the dated rows take two pages at 1,000 (one full, one short). The read pages the function now - the
    // comment here used to say the function returned the set in one call, and that stopped being true with the phase
    // protocol.
    expect(rpcCalls.filter((c) => c.name === 'job_expiry_candidates').length).toBe(3);
    expect(reads.filter((r) => r.or.some((o) => o.includes('and(posted_at.lt.'))).length).toBe(0);
    expect(result.markedExpired).toBe(500);
  });

  it("continues on id alone through the null head, before any dated row", async () => {
    const { runJobCleanup } = await loadCleanup();
    const now = Date.now();

    // These qualify through expires_at alone, so last_seen_at is null - and nulls first means they are the head of
    // the order, not a tail: a row never seen is the deadest state there is. A continuation of last_seen_at.gt can
    // never match them, so the head continues on id alone.
    const rows: Row[] = Array.from({ length: 1500 }, (_, i) => ({
      id: `c-null-${String(i).padStart(4, '0')}`,
      is_active: true,
      title: `Role ${i}`,
      company: 'Acme',
      source: 'wpjobs',
      source_type: 'direct',
      posted_at: null,
      last_seen_at: null,
      expires_at: daysAgo(1, now),
    }));

    const { client, reads } = fakeDb(rows);
    const result = await runJobCleanup(client, {});

    expect(result.markedExpired).toBe(1500);
    const expiryReads = reads.filter((r) => r.or.some((o) => o.includes('and(posted_at.lt.')));
    expect(expiryReads.length).toBe(2);
    // A null last_seen_at cannot be continued with last_seen_at.gt (it would never match again), so the second page
    // continues on id inside the null head.
    expect(expiryReads[1].method).toContainEqual(['is', 'last_seen_at', null]);
    expect(expiryReads[1].method).toContainEqual(['gt', 'id', 'c-null-0999']);
  });

  it("reads the null head before the dated rows, instead of stopping at the dated rows", async () => {
    const { runJobCleanup } = await loadCleanup();
    const now = Date.now();

    // The mixed case: 500 rows qualify through expires_at with no last_seen_at at all, and 10,000 dated rows the
    // guard preserves. It pins that the client asks for nulls first, so the rows with no last_seen_at are read on the
    // first page rather than left behind the dated block. Like the cell above it drives the fake client and cannot see
    // the migration's ORDER BY; the ORDER BY pin below and cleanupExpiryOrder.test.ts cover that.
    const rows: Row[] = [
      ...Array.from({ length: 10_000 }, (_, i) => ({
        id: `a-preserved-${String(i).padStart(4, '0')}`,
        is_active: true,
        title: `Role ${i}`,
        company: 'Acme',
        source: 'greenhouse',
        source_type: 'ats',
        posted_at: daysAgo(60, now),
        last_seen_at: daysAgo(1, now),
        expires_at: null,
      })),
      ...Array.from({ length: 500 }, (_, i) => ({
        id: `b-null-${String(i).padStart(4, '0')}`,
        is_active: true,
        title: `Old role ${i}`,
        company: 'Elsewhere',
        source: 'wpjobs',
        source_type: 'direct',
        posted_at: null,
        last_seen_at: null,
        expires_at: daysAgo(60, now),
      })),
    ];

    const { client } = fakeDb(rows);
    const result = await runJobCleanup(client, {});

    expect(result.markedExpired).toBe(500);
  });

  it("pins the function's own ORDER BY to the order the read uses", async () => {
    const fs = await import('node:fs/promises');
    const sql = await fs.readFile(
      'supabase/migrations/20261223d_job_expiry_candidates_order_by_last_seen.sql',
      'utf8'
    );
    const body = sql
      .replace(/--[^\n]*/g, ' ')
      .replace(/\s+/g, ' ')
      .toLowerCase();

    // One order for both paths. The read orders .order('last_seen_at', { nullsFirst: true }) and the function must
    // say the same thing, or the two paths read one set in two orders and a cursor position means different things to
    // each. Nothing else in the suite reads the function's body, so this is the cell that fails if the migration is
    // re-cut without its order.
    expect(body).toContain('order by j.last_seen_at asc nulls first, j.id asc');
    expect(body).not.toContain('order by j.posted_at');
  });
});

