import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";

// Row 69/7: a signed-in user with a country eligibility filter must not get an EMPTY or short page just
// because the first rows after the cursor are ineligible. The route scans a bounded number of raw rows
// (windows x window size), keeps going to fill the page, and never presents the unfiltered total as exact.
// Real handler, in-memory Supabase fake that honours order, limit and range.

const state = vi.hoisted(() => ({
  users: {} as Record<string, { id: string; email: string; user_metadata: Record<string, unknown> }>,
  tables: {} as Record<string, any[]>,
  maxRowsRead: 0,
  orExprs: [] as string[],
}));

vi.mock("@supabase/supabase-js", () => {
  function from(table: string) {
    let lim: number | null = null;
    let rng: [number, number] | null = null;
    const filters: Array<[string, unknown]> = [];
    let before: string | null = null; // keyset: rows strictly older than the cursor (posted_at is unique per row here)
    const run = () => {
      let data = (state.tables[table] || []).filter((r) => filters.every(([c, v]) => r[c] === v));
      if (before) data = data.filter((r) => r.posted_at < before!);
      const total = data.length;
      if (rng) data = data.slice(rng[0], rng[1] + 1);
      else if (lim !== null) data = data.slice(0, lim);
      if (table === "jobs" || table === "jobs_public") state.maxRowsRead += data.length;
      return { data, count: total, error: null };
    };
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") return (res: any, rej: any) => Promise.resolve(run()).then(res, rej);
        if (prop === "eq") return (c: string, v: unknown) => (filters.push([c, v]), b);
        if (prop === "or") return (expr: string) => {
          state.orExprs.push(expr);
          const m = /^posted_at\.lt\.([^,]+),and\(/.exec(expr);
          if (m) before = m[1];
          return b;
        };
        if (prop === "limit") return (n: number) => ((lim = n), b);
        if (prop === "range") return (a: number, z: number) => ((rng = [a, z]), b);
        if (prop === "maybeSingle" || prop === "single") return async () => ({ data: run().data[0] ?? null, error: null });
        return () => b;
      },
    });
    return b;
  }
  const client = {
    auth: {
      getUser: async (token: string) => {
        const user = state.users[token];
        return user ? { data: { user }, error: null } : { data: { user: null }, error: { message: "invalid" } };
      },
    },
    from,
    rpc: async () => ({ data: { allowed: true, retry_after: 0, current_count: 1 }, error: null }),
  };
  return { createClient: () => client };
});

vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

const NOW = Date.now();
const mk = (i: number, country: string) => ({
  id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
  title: `Engineer ${i}`, company: "Acme", location: country === "IN" ? "Bengaluru, India" : "Austin, United States",
  category: "engineering", remote: false, remote_scope: null, remote_eligibility: null, country_code: country,
  job_type: "full-time", verified: true, posted_at: new Date(NOW - i * 1000).toISOString(),
  created_at: new Date(NOW - i * 1000).toISOString(), apply_url: "", description: "", skills: [], top_keywords: [],
  company_id: "co_1", status: "active", is_active: true, companies: { name: "Acme", logo_url: null },
});

// Owner, 13 Dec 15:04 ("login jaroori he"): the feed requires a session, so a call that used to be a guest is
// now signed in as "tok-in" and asks for eligibility=off, so the set under test stays the one this file asserts.
const req = (url: string, token?: string) =>
  token
    ? new Request(url, { headers: { Authorization: `Bearer ${token}` } })
    : new Request(url + (url.includes("?") ? "&" : "?") + "eligibility=off", { headers: { Authorization: "Bearer tok-in" } });
let search: (r: Request) => Promise<Response>;

beforeAll(async () => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    COMPANY_GROUP_ID_SECRET: "group-secret-for-tests-0123456789",
    __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
  });
  search = (await import("@/app/api/jobs/search/route")).GET;
}, 60000);

beforeEach(() => {
  state.maxRowsRead = 0;
  state.users = { "tok-in": { id: "u_in", email: "in@example.com", user_metadata: {} } };
  // 40 newest rows are US-only (ineligible for an India user), then 30 India rows.
  const rows = [
    ...Array.from({ length: 40 }, (_, i) => mk(i + 1, "US")),
    ...Array.from({ length: 30 }, (_, i) => mk(i + 41, "IN")),
  ];
  state.tables = {
    jobs: rows,
    jobs_public: rows,
    user_preferences: [{ user_id: "u_in", locations: ["India"], eligibility_filter: true, salary_currency: null }],
    subscriptions: [],
  };
});

const get = async (qs: string) => (await search(req(`http://localhost/api/jobs/search?${qs}`, "tok-in"))).json();

describe("search eligibility filter fills the page", () => {
  it("small page size: 40 ineligible rows first still yields a full page (was an empty page)", async () => {
    const j = await get("page=1&pageSize=3");
    expect(j.jobs).toHaveLength(3);
    expect(j.jobs.every((r: any) => r.country === "IN")).toBe(true);
    expect(j.appliedEligibility?.countries).toEqual(["India"]);
    expect(j.hasNextPage).toBe(true);
    expect(j.nextCursor).toBeTruthy();
  });

  it("scan budget is bounded: never reads more than 5 windows of raw rows", async () => {
    await get("page=1&pageSize=3");
    // 5 windows x (window size + 1 look-ahead row) is the hard ceiling; the fake counts rows it returned.
    expect(state.maxRowsRead).toBeLessThanOrEqual(5 * 101);
  });

  it("total is labelled as an unfiltered estimate when the eligibility filter is applied", async () => {
    const j = await get("page=1&pageSize=3");
    expect(j.totalCountScope).toBe("unfiltered_estimate");
  });

  it("no filter active (guest): total scope is not marked as an unfiltered estimate", async () => {
    const j = await (await search(req("http://localhost/api/jobs/search?page=1&pageSize=3"))).json();
    expect(j.totalCountScope).toBe("matched");
    expect(j.appliedEligibility ?? null).toBeNull();
  });

  it("multi-word query: eligibility applies before paging, so the page is full", async () => {
    const j = await get("q=software%20engineer&page=1&pageSize=3");
    expect(j.jobs).toHaveLength(3);
    expect(j.jobs.every((r: any) => r.country === "IN")).toBe(true);
    expect(j.totalCountScope).toBe("unfiltered_estimate");
  });

  it("sparse eligibility beyond the bounded scan: empty page keeps hasNextPage and an advancing cursor", async () => {
    const us = Array.from({ length: 700 }, (_, i) => mk(i + 1, "US"));
    const inn = Array.from({ length: 5 }, (_, i) => mk(i + 701, "IN"));
    state.tables.jobs = [...us, ...inn];
    state.tables.jobs_public = [...us, ...inn];
    // sortBy=newest: this fake models the (posted_at, id) keyset only; the verified-led match order is covered by cursorOrder.test.ts
    const first = await get("page=1&pageSize=3&sortBy=newest");
    // The bounded scan is unchanged: 5 windows x 100 rows = 500 rows read, none of them eligible. The tail then runs
    // one page past the scan boundary carrying the eligibility clause, so in production the database returns the
    // eligible rows instead of a page of rejects. This fake does not evaluate PostgREST expressions, so the page here
    // is still empty - the clause is asserted below instead of being faked, which is the honest split.
    expect(first.jobs).toHaveLength(0);
    expect(first.hasNextPage).toBe(true);
    expect(first.nextCursor).toBeTruthy();
    // 5 x 101 for the bounded scan, plus at most one page for the tail: one extra, page-sized query, not an
    // unbounded read. The scan bound is what this asserts; the tail is a single bounded query after it.
    expect(state.maxRowsRead).toBeLessThanOrEqual(5 * 101 + 4);
    // The tail's query carries the eligibility predicate, the same clause /api/jobs/recommended uses, so an
    // eligibility reader's tail is filtered by the database and not left to an in-memory pass over rejects.
    expect(state.orExprs.some((e) => e.includes("country_code.eq.IN"))).toBe(true);
    // The cursor sits at or after the last scanned row (row 500), so continuing loses nothing.
    const [, lastId] = JSON.parse(Buffer.from(first.nextCursor, "base64url").toString("utf-8"));
    const lastScanned = us[499].id;
    const ids = [...us.map((r) => r.id), ...inn.map((r) => r.id)];
    expect(ids.indexOf(lastId)).toBeGreaterThanOrEqual(ids.indexOf(lastScanned));
    const second = await get(`page=2&pageSize=3&sortBy=newest&cursor=${encodeURIComponent(first.nextCursor)}`);
    expect(second.jobs).toHaveLength(3);
    expect(second.jobs.every((r: any) => r.country === "IN")).toBe(true);
  });
});
