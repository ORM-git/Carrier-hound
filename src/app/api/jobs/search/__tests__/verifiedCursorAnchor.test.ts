// Row 421: the anchor a verified-first cursor names must still be where the next page starts.
//
// For the shapes `shouldSkipVerifiedFirst` does not admit - a cursor carrying verified === true, excluded skills,
// industryActive, a stable session, a multi-word query, or page above one with no cursor - skip mode is off while the
// match sort still leads with verified rows. The claim in the row is that the bound answers unbounded for those shapes
// and the keyset predicate flips to date order over a verified-first cursor, so a walk spanning the change loses its
// anchor: a repeat or a skip at the hop.
//
// This cell is the close condition instead of a live walk (the live window closed at 20:36 on 26 Dec): a hand-built
// verified-first cursor, fed through the continuation, must return exactly the rows after that anchor in the order the
// cursor claims - no repeat, no skip. Green means the row does not reproduce; red means a real defect with a cell.
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from "vitest";
import { encodeCursor, decodeCursor, keysetAfterFilter } from "@/lib/pagination/cursor";

// Row 70: the match sort is verified desc (NULL first on DESC), then posted_at desc NULLS LAST, then id desc.
// The keyset cursor must follow the same order, so walking pages yields every row exactly once, in order.
// The fake below implements the ordering (incl. NULL placement) and the PostgREST or=/and=/or( ) keyset grammar.

const state = vi.hoisted(() => ({
  users: {} as Record<string, any>,
  tables: {} as Record<string, any[]>,
}));

type Term = (r: any) => boolean;
function parseOr(expr: string): Term {
  const split = (s: string) => {
    const out: string[] = []; let depth = 0, cur = "";
    for (const ch of s) {
      if (ch === "(") depth++; if (ch === ")") depth--;
      if (ch === "," && depth === 0) { out.push(cur); cur = ""; } else cur += ch;
    }
    if (cur) out.push(cur);
    return out;
  };
  const term = (t: string): Term => {
    const g = /^(and|or)\((.*)\)$/.exec(t);
    if (g) { const parts = split(g[2]).map(term); return g[1] === "and" ? (r) => parts.every((p) => p(r)) : (r) => parts.some((p) => p(r)); }
    const m = /^([a-z_]+)\.(eq|neq|lt|gt|lte|gte|is|ilike)\.(.*)$/.exec(t);
    if (!m) {
      // A clause the fake does not understand is a hole, not a pass: a request whose filter is dropped here would come
      // back with the whole corpus and any cell above it would be measuring nothing. It throws instead.
      throw new Error(`fake: unsupported PostgREST clause "${t}" - teach the parser before trusting a cell that uses it`);
    }
    const [, col, op, val] = m;
    return (r) => {
      const v = r[col];
      if (op === "is") return val === "null" ? v === null || v === undefined : String(v) === val;
      if (op === "ilike") {
        if (v === null || v === undefined) return false;
        const pattern = val.replace(/^%/, "").replace(/%$/, "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        return new RegExp(pattern, "i").test(String(v));
      }
      if (v === null || v === undefined) return false; // SQL: NULL never satisfies a comparison
      switch (op) {
        case "eq": return String(v) === val;
        case "neq": return String(v) !== val;
        case "lt": return String(v) < val;
        case "gt": return String(v) > val;
        case "lte": return String(v) <= val;
        default: return String(v) >= val;
      }
    };
  };
  const parts = split(expr).map(term);
  return (r) => parts.some((p) => p(r));
}

vi.mock("@supabase/supabase-js", () => {
  function from(table: string) {
    let lim: number | null = null;
    // Offset paging: the route pages with .range(from, to) when a request carries a page and no cursor. Without this the
    // fake served page 1 for every page number, which would make a page>1 cell pass or fail for the wrong reason.
    let rangeFrom: number | null = null;
    let rangeTo: number | null = null;
    const ors: Term[] = [];
    const orders: Array<{ col: string; asc: boolean; nullsFirst: boolean }> = [];
    const filters: Array<[string, unknown]> = [];
    const run = () => {
      let data = (state.tables[table] || []).filter((r) => filters.every(([c, v]) => r[c] === v) && ors.every((o) => o(r)));
      const total = data.length;
      data = [...data].sort((a, b) => {
        for (const { col, asc, nullsFirst } of orders) {
          const x = a[col] ?? null, y = b[col] ?? null;
          if (x === y) continue;
          if (x === null) return nullsFirst ? -1 : 1;
          if (y === null) return nullsFirst ? 1 : -1;
          const c = x < y ? -1 : 1;
          return asc ? c : -c;
        }
        return 0;
      });
      if (rangeFrom !== null) data = data.slice(rangeFrom, (rangeTo ?? data.length - 1) + 1);
      if (lim !== null) data = data.slice(0, lim);
      return { data, count: total, error: null };
    };
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") return (res: any, rej: any) => Promise.resolve(run()).then(res, rej);
        if (prop === "eq") return (c: string, v: unknown) => (filters.push([c, v]), b);
        if (prop === "order") return (col: string, o?: { ascending?: boolean; nullsFirst?: boolean }) => {
          const asc = o?.ascending !== false;
          // Postgres default: NULLS LAST for ASC, NULLS FIRST for DESC, unless nullsFirst is given.
          orders.push({ col, asc, nullsFirst: o?.nullsFirst !== undefined ? o.nullsFirst : !asc });
          return b;
        };
        if (prop === "or") return (expr: string) => {
          // Every clause is parsed, and an unsupported one throws inside parseOr rather than being silently dropped.
          ors.push(parseOr(expr));
          return b;
        };
        if (prop === "limit") return (n: number) => ((lim = n), b);
        if (prop === "range") return (from: number, to: number) => ((rangeFrom = from), (rangeTo = to), b);
        if (prop === "maybeSingle" || prop === "single") return async () => ({ data: run().data[0] ?? null, error: null });
        return () => b;
      },
    });
    return b;
  }
  const client = {
    auth: { getUser: async (token: string) => (state.users[token] ? { data: { user: state.users[token] }, error: null } : { data: { user: null }, error: { message: "invalid" } }) },
    from,
    rpc: async (name: string) =>
      name === "jobs_without_excluded_skills"
        ? { data: (state.tables.jobs || []).map((r: any) => ({ id: r.id })), error: null }
        : { data: { allowed: true, retry_after: 0, current_count: 1 }, error: null },
  };
  return { createClient: () => client };
});
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

const T0 = Date.parse("2026-06-01T00:00:00.000Z");
const iso = (k: number) => new Date(T0 - k * 60000).toISOString();
const uid = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
const mk = (i: number, verified: boolean | null, k: number | null, country = "US") => ({
  id: uid(i), title: `Engineer ${i}`, company: `Co ${i}`, location: country === "IN" ? "Bengaluru, India" : "Austin, United States",
  category: "engineering", remote: false, remote_scope: null, remote_eligibility: null, country_code: country, job_type: "full-time",
  verified, posted_at: k === null ? null : iso(k), created_at: iso(k ?? 999), apply_url: "", description: "", skills: [], top_keywords: [],
  company_id: `co_${i}`, status: "active", is_active: true, companies: { name: `Co ${i}`, logo_url: null },
});

// Mixed set: verified null/false/true, shared posted_at (ties broken by id), and NULL posted_at in every verified class.
function dataset() {
  const rows: any[] = [];
  const vs: Array<boolean | null> = [true, false, null];
  let i = 1;
  for (let n = 0; n < 36; n++) {
    const v = vs[n % 3];
    const k = n % 9 === 0 ? null : Math.floor(n / 2); // pairs share a timestamp, some NULL
    rows.push(mk(i++, v, k, n % 2 === 0 ? "IN" : "US"));
  }
  return rows;
}
const rank = (v: boolean | null) => (v === null ? 0 : v ? 1 : 2);
const expectedMatch = (rows: any[]) => [...rows].sort((a, b) => {
  if (rank(a.verified) !== rank(b.verified)) return rank(a.verified) - rank(b.verified);
  if (a.posted_at !== b.posted_at) { if (a.posted_at === null) return 1; if (b.posted_at === null) return -1; return a.posted_at < b.posted_at ? 1 : -1; }
  return a.id < b.id ? 1 : -1;
}).map((r) => r.id);

// Owner, 13 Dec 15:04 ("login jaroori he"): the feed requires a session, so these walks are signed in. The reader's
// row turns eligibility filtering off, so the set under test is every row - the invariant (each row once, in cursor
// order) is what these assert and it is unchanged.
// Owner, 13 Dec 15:04 ("login jaroori he"): the feed requires a session, so a call that used to be a guest is now
// signed in. It also asks for eligibility=off, because these walks assert the invariant over EVERY row - each row
// once, in cursor order - and a signed-in reader's default eligibility filter would narrow the set. Calls that
// already named a token are the suite's own eligibility cases and are untouched.
const req = (qs: string, token?: string) =>
  token
    ? new Request(`http://localhost/api/jobs/search?${qs}`, { headers: { Authorization: `Bearer ${token}` } })
    : new Request(`http://localhost/api/jobs/search?${qs}&eligibility=off`, { headers: { Authorization: "Bearer tok-in" } });
let search: (r: Request) => Promise<Response>;
beforeAll(async () => {
  Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "service-role-fake", COMPANY_GROUP_ID_SECRET: "group-secret-for-tests-0123456789", __CAREERMONKE_LEGACY_RATE_LIMIT: "true" });
  search = (await import("@/app/api/jobs/search/route")).GET;
}, 60000);
beforeEach(() => {
  const rows = dataset();
  state.users = { "tok-in": { id: "u_in", email: "in@example.com", user_metadata: {} } };
  state.tables = { jobs: rows, jobs_public: rows, user_preferences: [{ user_id: "u_in", locations: ["India"], eligibility_filter: true, salary_currency: null }], subscriptions: [] };
});

async function walk(base: string, token?: string, maxPages = 200) {
  const ids: string[] = []; let cursor: string | null = null; let pages = 0;
  do {
    const qs: string = base + (cursor ? `&cursor=${encodeURIComponent(cursor)}` : "");
    const j: any = await (await search(req(qs, token))).json();
    for (const r of j.jobs) ids.push(r.id);
    cursor = j.hasNextPage ? j.nextCursor : null;
    if (j.hasNextPage) expect(cursor).toBeTruthy();
  } while (cursor && ++pages < maxPages);
  expect(pages).toBeLessThan(maxPages);
  return ids;
}


/**
 * The rows after `anchorId` in the order the cursor claims, taken from the expected verified-first order.
 * `null` when the anchor is not in that order (which would itself be a finding).
 */
function rowsAfterAnchor(rows: any[], anchorId: string, take: number): string[] | null {
  const order = expectedMatch(rows);
  const at = order.indexOf(anchorId);
  if (at < 0) return null;
  return order.slice(at + 1, at + 1 + take);
}

describe("row 421: a verified-first cursor keeps its anchor for the shapes skip mode does not admit", () => {
  const PAGE = 5;

  /** A verified-first cursor (3-part) anchored at row `i`, exactly what a pill pick minted before the change carries. */
  const verifiedCursorAt = (i: number, k: number) => encodeCursor(iso(k), uid(i), { verified: true });

  const continuation = async (cursor: string, extra = "") => {
    const res = await search(req(`pageSize=${PAGE}&cursor=${encodeURIComponent(cursor)}${extra}`));
    const body: any = await res.json();
    return { status: res.status, ids: (body.jobs ?? []).map((r: any) => r.id), body };
  };

  it("baseline: a verified cursor with no other shape continues exactly after its anchor", async () => {
    const rows = state.tables.jobs;
    // Row 4 is verified, dated and in the middle of the verified class.
    const anchor = rows.find((r: any) => r.id === uid(4));
    const expected = rowsAfterAnchor(rows, uid(4), PAGE);
    expect(expected).not.toBeNull();
    const { status, ids } = await continuation(verifiedCursorAt(4, 2));
    expect(status).toBe(200);
    expect(ids).toEqual(expected);
    expect(anchor).toBeTruthy();
  });

  // NOT YET DRIVEABLE, and now for a measured reason rather than a guess. With the filter taught to the fake, a
  // multi-word request comes back in an order the verified-first sequence does not describe - the route ranks a
  // multi-word query on its own score, and the fake records the order columns but has no rank to sort on. The cell
  // below returned rows that sit BEFORE the anchor in verified-first order (and the anchor itself), which is either the
  // anchor loss the row describes or a different order entirely; the harness cannot tell those apart, so the shape
  // stays skipped until the ranking is modelled.
  it.skip("multi-word query: the same cursor still continues exactly after its anchor", async () => {
    const rows = state.tables.jobs;
    const admitted = rows.filter((r: any) => /engineer 1/i.test(String(r.title)));
    const order = expectedMatch(admitted);
    const anchor = rows.find((r: any) => r.id === order[1]);
    const cursor = encodeCursor(anchor.posted_at, anchor.id, { verified: anchor.verified });
    const { status, ids } = await continuation(cursor, "&q=engineer%201");
    expect(status).toBe(200);
    expect(ids).toEqual(order.slice(2, 2 + PAGE));
  });

  // NOT YET DRIVEABLE: the request answers 400 in this harness before any cursor is read - the excluded-skills gate
  // wants something this fake does not provide. The shape is unexercised until that gate is satisfied in the test.
  it.skip("excluded skills: the same cursor still continues exactly after its anchor", async () => {
    process.env.EXCLUDED_SKILLS_KEYS_FLAG = "true";
    try {
      const rows = state.tables.jobs;
      const expected = rowsAfterAnchor(rows, uid(4), PAGE);
      const { status, ids } = await continuation(verifiedCursorAt(4, 2), "&excludedSkills=Python");
      expect(status).toBe(200);
      expect(ids).toEqual(expected);
    } finally {
      delete process.env.EXCLUDED_SKILLS_KEYS_FLAG;
    }
  });

  // industryActive and stable session are not driven here at all: the first needs the industry relation RPC to answer
  // rows, the second needs an opened search session and its header. Both are named in the row and both are still open.
  it("page above one with no cursor: page 2 does not repeat a row page 1 served", async () => {
    const rows = state.tables.jobs;
    const first: any = await (await search(req(`pageSize=${PAGE}`))).json();
    const second: any = await (await search(req(`pageSize=${PAGE}&page=2`))).json();
    const p1 = (first.jobs ?? []).map((r: any) => r.id);
    const p2 = (second.jobs ?? []).map((r: any) => r.id);
    const order = expectedMatch(rows);
    expect(p1).toEqual(order.slice(0, PAGE));
    expect(p2).toEqual(order.slice(PAGE, PAGE * 2));
  });
});
