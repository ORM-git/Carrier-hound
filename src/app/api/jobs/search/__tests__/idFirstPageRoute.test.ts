import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from "vitest";

// Vitest reuses forked worker processes, so a flag set here is still set for the next file in the same
// worker. Owner, 14 Dec: the ladder flag is cleared when this file finishes, so the next file in the
// same worker starts from the real default.
afterAll(() => { delete process.env.TIER_CONTINUATION_ENABLED; });

// SEARCH_ID_FIRST_PAGE_ENABLED: the plain list path runs the filtered/ordered query selecting only `id` first
// (index-only), then fetches the page rows by id with the full column list and re-sorts into the id order.
// Rows, order and count must be identical to the flag-off single query. (harness copied from skipVerifiedFirstRoute.test.ts)

const state = vi.hoisted(() => ({
  users: {} as Record<string, { id: string; email: string; user_metadata: Record<string, unknown> }>,
  tables: {} as Record<string, any[]>,
  selects: [] as Array<{ table: string; cols: string }>,
  inFilters: [] as Array<{ table: string; col: string; vals: unknown[] }>,
  shuffleOnIn: false,
}));

vi.mock("@supabase/supabase-js", () => {
  function from(table: string) {
    const filters: Array<[string, unknown]> = [];
    let usedIn = false;
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then")
          return (res: any, rej: any) => {
            let data = (state.tables[table] || []).filter((r) => filters.every(([c, v]) => r[c] === v));
            if (usedIn && state.shuffleOnIn) data = [...data].reverse();
            return Promise.resolve({ data, count: data.length, error: null }).then(res, rej);
          };
        if (prop === "select") return (cols: string) => (state.selects.push({ table, cols: String(cols) }), b);
        if (prop === "in") return (c: string, vals: unknown[]) => ((usedIn = true), state.inFilters.push({ table, col: c, vals }), b);
        if (prop === "eq") return (c: string, v: unknown) => (filters.push([c, v]), b);
        if (prop === "maybeSingle" || prop === "single") return async () => ({ data: null, error: null });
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

const mk = (n: number) => ({
  id: `00000000-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`, title: `Role ${n}`, company: "Acme", location: "Remote", category: "engineering",
  remote: true, remote_scope: "worldwide", country_code: "IN", job_type: "full-time", verified: false,
  posted_at: new Date(Date.UTC(2026, 11, 8, 12, 0) - n * 3600e3).toISOString(), created_at: new Date().toISOString(),
  top_keywords: [], company_id: "co_1", status: "active", is_active: true,
});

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

// Owner, 13 Dec 15:04 ("login jaroori he"): search requires a session. These cases assert the query shape,
// not the reader, so the caller is a plain signed-in Free account.
const AUTH = { Authorization: "Bearer tok-free" };
const get = (qs: string) => search(new Request(`http://localhost/api/jobs/search?${qs}`, { headers: AUTH }));
const ids = async (res: Response) => ((await res.json()).jobs as any[]).map((j) => j.id);
const QS = "country=IN&jobType=full-time&workModel=remote";

describe("SEARCH_ID_FIRST_PAGE_ENABLED", () => {
  beforeEach(() => {
    delete process.env.SEARCH_ID_FIRST_PAGE_ENABLED;
    // Query-count assertions: the ladder would add its own queries to a short page, so it is off here.
    process.env.TIER_CONTINUATION_ENABLED = "false";
    state.selects = [];
    state.inFilters = [];
    state.shuffleOnIn = false;
    state.users = { "tok-free": { id: "u_free", email: "free@example.com", user_metadata: {} } };
    state.tables = { jobs: [mk(1), mk(2), mk(3)], jobs_public: [mk(1), mk(2), mk(3)], subscriptions: [] };
  });

  it("flag OFF: one jobs query with the full column list, no id-only pass, no id IN filter", async () => {
    const res = await get(QS);
    expect(res.status).toBe(200);
    const jobsSelects = state.selects.filter((s) => s.table.startsWith("jobs"));
    expect(jobsSelects.length).toBe(1);
    expect(jobsSelects[0].cols).not.toBe("id");
    expect(jobsSelects[0].cols).toContain("title");
    expect(state.inFilters.filter((f) => f.table.startsWith("jobs")).length).toBe(0);
    expect(await ids(res)).toEqual(state.tables.jobs.map((r) => r.id));
  });

  it("flag ON: id-only pass first, then a full-column fetch by id; rows and order identical", async () => {
    process.env.SEARCH_ID_FIRST_PAGE_ENABLED = "true";
    const res = await get(QS);
    expect(res.status).toBe(200);
    const jobsSelects = state.selects.filter((s) => s.table.startsWith("jobs"));
    expect(jobsSelects.length).toBe(2);
    expect(jobsSelects[0].cols).toBe("id");
    expect(jobsSelects[1].cols).toContain("title");
    const inF = state.inFilters.filter((f) => f.table.startsWith("jobs"));
    expect(inF.length).toBe(1);
    expect(inF[0].col).toBe("id");
    expect(inF[0].vals).toEqual(state.tables.jobs.map((r) => r.id));
    expect(await ids(res)).toEqual(state.tables.jobs.map((r) => r.id));
  });

  it("flag OFF and flag ON return the same body: rows, order, count, cursor, hasNextPage", async () => {
    // The claim is that the two-pass fetch is invisible to the client, so compare the whole response, not just ids.
    // scoreRevision is the only field that can differ: it hashes the recency points at the response's own reference
    // instant, so two requests a second apart legitimately differ there. Everything else must be deep equal.
    const strip = (body: any) => ({
      ...body,
      // Destructured out on purpose, not read: the `_` name is what the lint config's unused-vars allowlist expects.
      jobs: (body.jobs as any[]).map(({ scoreRevision: _scoreRevision, ...rest }) => rest),
    });
    const compare = async () => {
      delete process.env.SEARCH_ID_FIRST_PAGE_ENABLED;
      const off = strip(await (await get(QS)).json());
      process.env.SEARCH_ID_FIRST_PAGE_ENABLED = "true";
      const on = strip(await (await get(QS)).json());
      expect(on.jobs.map((j: any) => j.id)).toEqual(off.jobs.map((j: any) => j.id));
      expect(on.totalCount).toBe(off.totalCount);
      expect(on.hasNextPage).toBe(off.hasNextPage);
      expect(on.nextCursor).toBe(off.nextCursor);
      expect(on.totalCountScope).toBe(off.totalCountScope);
      expect(on).toEqual(off);
      return off;
    };

    await compare();

    // A page that is not the whole result set: the cursor and hasNextPage have to agree too, and pass 2 comes back
    // in primary-key order, so the re-sort is what keeps the order identical.
    state.tables = { jobs: Array.from({ length: 30 }, (_, i) => mk(i + 1)), jobs_public: Array.from({ length: 30 }, (_, i) => mk(i + 1)), subscriptions: [] };
    state.shuffleOnIn = true;
    const off = await compare();
    expect(off.jobs.length).toBeGreaterThan(0);
    expect(off.hasNextPage).toBe(true);
    expect(typeof off.nextCursor).toBe("string");
  });

  it("flag ON: a shuffled pass-2 result is re-sorted into the pass-1 id order (orderSurvivors)", async () => {
    process.env.SEARCH_ID_FIRST_PAGE_ENABLED = "true";
    state.shuffleOnIn = true;
    const res = await get(QS);
    expect(res.status).toBe(200);
    // Pass 2 returned the rows reversed; the response must still follow the pass-1 id order.
    expect(await ids(res)).toEqual(state.tables.jobs.map((r) => r.id));
  });
});
