import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The expiry read's cursor.
 *
 * The read used to be one .limit(1000) with no cursor. About 92% of the candidate set is rows the open-board
 * exemption preserves, so a run examined 1,000 rows, preserved most of them, expired a handful, and the next
 * run read the same 1,000 again. A keyset cursor on (posted_at, id) is what makes the window move.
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
 * It answers with the shape the real function returns - the candidate rows plus total_count - and applies the same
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
    const ap = a.posted_at ?? '~'; // nulls last, as the function orders them
    const bp = b.posted_at ?? '~';
    if (ap !== bp) return ap < bp ? -1 : 1;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  const page = matched.slice(0, Number(args?.p_limit ?? matched.length));
  return { data: page.map((r) => ({ ...r, total_count: matched.length })), error: null };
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
    const rec: { or: string[]; method: [string, string, any][]; limit: number | null } = { or: [], method: [], limit: null };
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
      order: () => q,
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
          .sort((a, b) => {
            const ap = a.posted_at ?? '~'; // nulls last, as the query asks for
            const bp = b.posted_at ?? '~';
            if (ap !== bp) return ap < bp ? -1 : 1;
            return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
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

  it("expires the rows behind a full page of preserved ones instead of re-reading that page forever", async () => {
    const { runJobCleanup } = await loadCleanup();
    const now = Date.now();

    // The shape of the real set: a full page of live board jobs the exemption preserves (posted 60 days ago,
    // seen yesterday), then the rows that should expire. Posted dates differ by a day so the preserved block
    // sorts first, exactly as it does when the window opens on the oldest postings.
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

    const { client, reads } = fakeDb(rows);
    const result = await runJobCleanup(client, {});

    // Before the cursor this was 0: the one 1,000-row read was the whole preserved block.
    expect(result.markedExpired).toBe(500);
    // Two expiry pages (the third read in the log is the purge query, which has its own filter), and the second
    // one asked to continue after the last row of the first rather than starting over.
    const expiryReads = reads.filter((r) => r.or.some((o) => o.includes('and(posted_at.lt.')));
    expect(expiryReads.length).toBe(2);
    expect(expiryReads[1].or.length).toBe(2);
    expect(expiryReads[1].or[1]).toContain('posted_at.gt.');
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
    expect(rpcCalls.filter((c) => c.name === 'job_expiry_candidates').length).toBe(1);
    // One call, not ten pages: the function's bound is the run's bound.
    expect(reads.filter((r) => r.or.some((o) => o.includes('and(posted_at.lt.'))).length).toBe(0);
    expect(result.markedExpired).toBe(500);
  });

  it("continues on id alone once the posted_at values run out", async () => {
    const { runJobCleanup } = await loadCleanup();
    const now = Date.now();

    // These qualify through last_seen_at only, so posted_at is null and sorts last.
    const rows: Row[] = Array.from({ length: 1500 }, (_, i) => ({
      id: `c-null-${String(i).padStart(4, '0')}`,
      is_active: true,
      title: `Role ${i}`,
      company: 'Acme',
      source: 'wpjobs',
      source_type: 'direct',
      posted_at: null,
      last_seen_at: daysAgo(30, now),
      expires_at: null,
    }));

    const { client, reads } = fakeDb(rows);
    const result = await runJobCleanup(client, {});

    expect(result.markedExpired).toBe(1500);
    const expiryReads = reads.filter((r) => r.or.some((o) => o.includes('and(posted_at.lt.')));
    expect(expiryReads.length).toBe(2);
    // A null posted_at cannot be continued with posted_at.gt (it would never match again), so the second page
    // continues on id inside the null tail.
    expect(expiryReads[1].method).toContainEqual(['is', 'posted_at', null]);
    expect(expiryReads[1].method).toContainEqual(['gt', 'id', 'c-null-0999']);
  });
  it("reads the null tail when dated rows come first, instead of stopping at the dated rows", async () => {
    const { runJobCleanup } = await loadCleanup();
    const now = Date.now();

    // The mixed case, and the one the cursor got wrong: a full page of dated rows the exemption preserves, then
    // rows with no posted_at that qualify through last_seen_at alone. posted_at sorts last and every comparison
    // against null is null, so a continuation of posted_at.gt alone can never return the null rows - the read
    // would stop at the dated rows and report the end of the set over a tail it never examined.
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
        id: `b-null-${String(i).padStart(4, '0')}`,
        is_active: true,
        title: `Old role ${i}`,
        company: 'Elsewhere',
        source: 'wpjobs',
        source_type: 'direct',
        posted_at: null,
        last_seen_at: daysAgo(60, now),
        expires_at: null,
      })),
    ];

    const { client } = fakeDb(rows);
    const result = await runJobCleanup(client, {});

    expect(result.markedExpired).toBe(500);
  });
});

