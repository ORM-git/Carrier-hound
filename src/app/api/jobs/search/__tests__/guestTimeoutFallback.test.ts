import { decodeCursor } from "@/lib/pagination/cursor";
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";

// Timeout-only fallback: when the verified-first list query hits a statement timeout (57014), the handler retries ONCE in
// posted_at order and puts verified rows first inside the window in app code. A normal search keeps today's ordering.
// (harness copied from listSelectCompaniesJoin.test.ts)
// Row 9 original note: signed-in Free sees salary on the single-job detail. The unmasking is only real if the
// non-Pro service-key detail query actually selects the salary columns, so this spies the select list
// the real handler sends for ?id= and also checks the response for Free, guest and Pro.

const state = vi.hoisted(() => ({
  users: {} as Record<string, { id: string; email: string; user_metadata: Record<string, unknown> }>,
  tables: {} as Record<string, any[]>,
  selects: [] as Array<{ table: string; cols: string }>,
  queries: [] as Array<{ table: string; orders: string[]; limit: number | null; hasCursor: boolean; postedAfter?: string }>,
  failVerifiedOrder: false,
  failAlways: false,
  failTimes: 0,
}));

vi.mock("@supabase/supabase-js", () => {
  function from(table: string) {
    const filters: Array<[string, unknown]> = [];
    const q = { table, orders: [] as string[], limit: null as number | null, hasCursor: false } as { table: string; orders: string[]; limit: number | null; hasCursor: boolean; postedAfter?: string };
    let recorded = false;
    const run = () => {
      if (table.startsWith("jobs") && !recorded) { recorded = true; state.queries.push(q); }
      if (table.startsWith("jobs") && (state.failTimes > 0 || state.failAlways || (state.failVerifiedOrder && q.orders.includes("verified")))) {
        if (state.failTimes > 0) state.failTimes -= 1;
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
        if (prop === "gte") return (c: string, v: unknown) => (/posted_at/.test(c) && (q.postedAfter = String(v)), b);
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
const _JOB = {
  id: ID, title: "Senior Engineer", company: "Acme Corp", location: "Remote", category: "engineering",
  remote: true, remote_scope: "worldwide", country_code: "US", job_type: "full-time", verified: true,
  posted_at: new Date().toISOString(), created_at: new Date().toISOString(),
  salary_min: 120000, salary_max: 150000, currency: "USD", salary_period: "year",
  top_keywords: ["TypeScript"], company_id: "co_1", status: "active", is_active: true,
  companies: { name: "Acme Corp", logo_url: null },
};

const req = (url: string, token?: string) => new Request(url, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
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
  state.failTimes = 0;
  state.tables = {
    jobs: [mk(1, false), mk(2, true), mk(3, false), mk(4, true), mk(5, false)], subscriptions: [],
    jobs_public: [mk(1, false), mk(2, true), mk(3, false), mk(4, true), mk(5, false)],
  };
});

const get = (qs: string) => search(req(`http://localhost/api/jobs/search?${qs}`));
const _titles = async (res: Response) => ((await res.json()).jobs as any[]).map((j) => j.title);

describe("guest list: statement-timeout fallback", () => {
  it("normal search: verified-first order, one query, no fallback", async () => {
    const res = await get("pageSize=4");
    expect(res.status).toBe(200);
    expect(state.queries).toHaveLength(1);
    expect((await res.json()).jobs.length).toBeGreaterThan(0);
    expect(state.queries[0].orders).toEqual(["verified", "posted_at", "id"]);
  });
  it("57014 on the verified-first query: the retry carries the same order, so the page is the page the same URL returns without a timeout", async () => {
    // This test used to pin the opposite: the retry re-issued in plain date order and app code lifted verified rows
    // to the front of that window. That reads a different population - a verified job older than the newest page is
    // on the page for one load and absent for the other - so the same URL answered two different first pages
    // depending on whether the database timed out. twoLoadsSamePage.test.ts is the property; this pins the query
    // the retry issues.
    const clean = await (await get("pageSize=4")).json();
    state.queries = [];
    // Two timeouts: the first attempt and the estimated-count retry, so the third query is the verified-first
    // retry this test is about, not the count fallback.
    state.failTimes = 2;
    const res = await get("pageSize=4");
    expect(res.status).toBe(200);
    expect(state.queries).toHaveLength(3);
    for (const q of state.queries) expect(q.orders).toEqual(["verified", "posted_at", "id"]);
    expect(state.queries[2].limit).toBe(5); // pageSize + 1
    const body = await res.json();
    expect(body.jobs.map((j: any) => j.title)).toEqual(clean.jobs.map((j: any) => j.title));
    expect(body.hasNextPage).toBe(true);
    // The cursor carries the verified key, like the primary's, so the next page continues the same order.
    const cur: any = decodeCursor(String(body.nextCursor));
    expect(String(cur.id)).toContain("0004");
    expect(cur.verified).toBe(true);
  });
  it("a persistent timeout ends in the degraded 503 after a bounded three queries (no loop)", async () => {
    state.failAlways = true;
    const res = await get("pageSize=4");
    expect(res.status).toBe(503);
    // verified-first, then the plain posted_at retry, then one windowed rung; never more
    expect(state.queries).toHaveLength(3);
    expect(state.queries[2].postedAfter).toBeDefined();
  });
  it("57014 twice, then the windowed rung answers: 200 with recent jobs flagged as windowed", async () => {
    state.failTimes = 2;
    const res = await get("pageSize=4");
    expect(res.status).toBe(200);
    expect(state.queries).toHaveLength(3);
    const rung = state.queries[2];
    expect(rung.postedAfter).toBeDefined();
    const ageDays = (Date.now() - Date.parse(String(rung.postedAfter))) / 86_400_000;
    expect(ageDays).toBeGreaterThan(29.9);
    expect(ageDays).toBeLessThan(30.1);
    expect(res.headers.get("x-cm-windowed")).toBe("30");
    const body = await res.json();
    expect(body.windowed).toBe(true);
    expect(body.windowDays).toBe(30);
    expect(body.jobs.length).toBeGreaterThan(0);
  });
});
