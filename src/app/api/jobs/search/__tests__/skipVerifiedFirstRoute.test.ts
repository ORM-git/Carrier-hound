import { decodeCursor } from "@/lib/pagination/cursor";
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";

// SEARCH_SKIP_VERIFIED_FIRST_ENABLED: unindexed-filter first pages go straight to the date-order query (no verified-first attempt).
// posted_at order and puts verified rows first inside the window in app code. A normal search keeps today's ordering.
// (harness copied from listSelectCompaniesJoin.test.ts)
// Row 9 original note: signed-in Free sees salary on the single-job detail. The unmasking is only real if the
// non-Pro service-key detail query actually selects the salary columns, so this spies the select list
// the real handler sends for ?id= and also checks the response for Free, guest and Pro.

const state = vi.hoisted(() => ({
  users: {} as Record<string, { id: string; email: string; user_metadata: Record<string, unknown> }>,
  tables: {} as Record<string, any[]>,
  selects: [] as Array<{ table: string; cols: string }>,
  queries: [] as Array<{ table: string; orders: string[]; limit: number | null; hasCursor: boolean }>,
  failVerifiedOrder: false,
  failAlways: false,
}));

vi.mock("@supabase/supabase-js", () => {
  function from(table: string) {
    const filters: Array<[string, unknown]> = [];
    const q = { table, orders: [] as string[], limit: null as number | null, hasCursor: false };
    let recorded = false;
    const run = () => {
      if (table.startsWith("jobs") && !recorded) { recorded = true; state.queries.push(q); }
      if (table.startsWith("jobs") && (state.failAlways || (state.failVerifiedOrder && q.orders.includes("verified")))) {
        return { data: null, count: null, error: { code: "57014", message: "canceling statement due to statement timeout" } };
      }
      const data = (state.tables[table] || []).filter((r) => filters.every(([c, v]) => r[c] === v));
      return { data, count: data.length, error: null };
    };
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") return (res: any, rej: any) => Promise.resolve(run()).then(res, rej);
        if (prop === "select") return (cols: string) => (state.selects.push({ table, cols: String(cols) }), b);
        if (prop === "order") return (c: string) => (q.orders.push(c), b);
        if (prop === "limit") return (n: number) => ((q.limit = n), b);
        if (prop === "or") return (f: string) => (/posted_at\.lt/.test(f) && (q.hasCursor = true), b);
        if (prop === "eq") return (c: string, v: unknown) => (filters.push([c, v]), b);
        if (prop === "maybeSingle" || prop === "single") return async () => ({ data: run().data?.[0] ?? null, error: null });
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

const ID = "22222222-2222-4222-8222-222222222222";
const mk = (n: number, verified: boolean) => ({
  id: `00000000-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`, title: `Role ${n}`, company: "Acme", location: "Remote", category: "engineering",
  remote: true, remote_scope: "worldwide", country_code: "US", job_type: "full-time", verified,
  posted_at: new Date(Date.UTC(2026, 11, 8, 12, 0) - n * 3600e3).toISOString(), created_at: new Date().toISOString(),
  top_keywords: [], company_id: "co_1", status: "active", is_active: true,
});
const JOB = {
  id: ID, title: "Senior Engineer", company: "Acme Corp", location: "Remote", category: "engineering",
  remote: true, remote_scope: "worldwide", country_code: "US", job_type: "full-time", verified: true,
  posted_at: new Date().toISOString(), created_at: new Date().toISOString(),
  salary_min: 120000, salary_max: 150000, currency: "USD", salary_period: "year",
  top_keywords: ["TypeScript"], company_id: "co_1", status: "active", is_active: true,
  companies: { name: "Acme Corp", logo_url: null },
};

// Owner, 13 Dec 15:04 ("login jaroori he"): the feed requires a session, so a call that used to be a guest is
// now signed in as "tok-free" and asks for eligibility=off, so the set under test stays the one this file asserts.
const req = (url: string, token?: string) =>
  token
    ? new Request(url, { headers: { Authorization: `Bearer ${token}` } })
    : new Request(url + (url.includes("?") ? "&" : "?") + "eligibility=off", { headers: { Authorization: "Bearer tok-free" } });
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
  state.selects = [];
  state.users = {
    "tok-free": { id: "u_free", email: "free@example.com", user_metadata: {} },
    "tok-pro": { id: "u_pro", email: "pro@example.com", user_metadata: {} },
  };
  state.queries = [];
  state.failVerifiedOrder = false;
  state.failAlways = false;
  state.tables = {
    jobs: [mk(1, false), mk(2, true), mk(3, false), mk(4, true), mk(5, false)], subscriptions: [],
    jobs_public: [mk(1, false), mk(2, true), mk(3, false), mk(4, true), mk(5, false)],
  };
});

const get = (qs: string) => search(req(`http://localhost/api/jobs/search?${qs}`));
const titles = async (res: Response) => ((await res.json()).jobs as any[]).map((j) => j.title);

describe("SEARCH_SKIP_VERIFIED_FIRST_ENABLED", () => {
  const FLAG = "SEARCH_SKIP_VERIFIED_FIRST_ENABLED";
  beforeEach(() => { delete process.env[FLAG]; });

  it("flag OFF, unindexed filter: verified-first query as before", async () => {
    const res = await get("pageSize=4&jobType=full-time");
    expect(res.status).toBe(200);
    expect(state.queries).toHaveLength(1);
    expect(state.queries[0].orders).toEqual(["verified", "posted_at", "id"]);
  });

  it("flag ON, unindexed filter, first page: one date-order query, verified first inside the window, 2-part cursor", async () => {
    // Each job from its own company, so the per-company cap cannot bind and this test is about the ordering rule
    // alone. The cap has its own test below - the two rules were tangled in this one assertion before, and it
    // pinned neither: it asserted the order the cap happened to produce rather than the order the page must have.
    state.tables.jobs = [mk(1, false), mk(2, true), mk(3, false), mk(4, true), mk(5, false)]
      .map((j, i) => ({ ...j, company: `Company ${i}`, company_id: `co_${i}` }));
    state.tables.jobs_public = state.tables.jobs;
    process.env[FLAG] = "true";
    const res = await get("pageSize=4&jobType=full-time");
    expect(res.status).toBe(200);
    expect(state.queries).toHaveLength(1);
    expect(state.queries[0].orders).toEqual(["posted_at", "id"]);
    const body = await res.json();
    const jobs = body.jobs as any[];

    // Verified first, and inside each verified group the dates never go newer again. That second half is a
    // property of the page, not a description of the code: nothing asserted it before, and the company cap was
    // breaking it on the live site (a company's fourth job was moved to the end of the page).
    expect(jobs.map((j) => j.title)).toEqual(["Role 2", "Role 4", "Role 1", "Role 3"]);
    // The order above encodes both rules; state them separately so a change to either one fails with its own name.
    // mk(2) and mk(4) are the verified rows; mk(1) is the newest job overall and must still sit behind them.
    const byTitle = new Map(jobs.map((j) => [j.title, j]));
    const group = (titles: string[]) => titles.map((t) => byTitle.get(t) as any);
    const desc = (rows: any[]) => rows.every((r, i) => i === 0 || new Date(r.postedAt).getTime() <= new Date(rows[i - 1].postedAt).getTime());
    expect(group(["Role 2", "Role 4"]).map((r) => r.title)).toEqual(["Role 2", "Role 4"]);
    expect(desc(group(["Role 2", "Role 4"]))).toBe(true); // verified rows, date-descending inside the group
    expect(desc(group(["Role 1", "Role 3"]))).toBe(true); // unverified rows, same rule
    const cur: any = decodeCursor(String(body.nextCursor));
    expect(cur.verified).toBeUndefined();
  });

  it("five distinct companies fill a page of four in order, and the page says there is more", async () => {
    // The per-company cap that used to shorten this page is gone: a company's position in the feed is now decided by
    // the order (rank inside its own company, see companyOrder.ts), so a page of distinct companies is never trimmed
    // and no row is deferred. The cap's own properties - distinct companies on page 1, every row served exactly once
    // across the walk - are asserted in search/__tests__/companyOrderRoute.test.ts.
    state.tables.jobs = [mk(1, false), mk(2, false), mk(3, false), mk(4, false), mk(5, false)];
    state.tables.jobs_public = state.tables.jobs;
    process.env[FLAG] = "true";
    const res = await get("pageSize=4&jobType=full-time");
    const body = await res.json();
    const jobs = body.jobs as any[];
    expect(jobs).toHaveLength(4);
    expect(jobs.map((j) => j.title)).toEqual(["Role 1", "Role 2", "Role 3", "Role 4"]);
    expect(body.hasNextPage).toBe(true);
  });

  it("flag ON, no unindexed filter: unchanged verified-first query", async () => {
    process.env[FLAG] = "true";
    await get("pageSize=4");
    expect(state.queries[0].orders).toEqual(["verified", "posted_at", "id"]);
  });

  it("flag ON, strict true only", async () => {
    process.env[FLAG] = "1";
    await get("pageSize=4&jobType=full-time");
    expect(state.queries[0].orders).toEqual(["verified", "posted_at", "id"]);
  });

  it("flag ON, other sort: unchanged", async () => {
    process.env[FLAG] = "true";
    await get("pageSize=4&jobType=full-time&sortBy=date");
    expect(state.queries[0].orders).not.toContain("verified");
  });

  it("flag ON with stable pagination active (flag + 32-char secret): skip mode stays off, verified-first query", async () => {
    process.env[FLAG] = "true";
    process.env.SEARCH_STABLE_PAGINATION_ENABLED = "true";
    process.env.FEED_SESSION_SECRET = "s".repeat(40);
    try {
      await get("pageSize=4&jobType=full-time");
      expect(state.queries[0].orders).toEqual(["verified", "posted_at", "id"]);
    } finally {
      delete process.env.SEARCH_STABLE_PAGINATION_ENABLED;
      delete process.env.FEED_SESSION_SECRET;
    }
  });
});
