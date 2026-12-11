import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";

// A salary filter that matches no row can never fill an ordered LIMIT: the page query walks the feed order and the LIMIT
// only stops early when rows pass, so with nothing to pass it runs to the statement timeout and the timeout ladder re-runs
// it (46.7s measured live on ?salary_min=1000000). The route now asks the same question with a one-row probe ordered by
// salary_min, so jobs_salary_min_idx can answer it, and serves an empty page when the answer is "nothing".
// (harness copied from guestTimeoutFallback.test.ts)

const state = vi.hoisted(() => ({
  tables: {} as Record<string, any[]>,
  queries: [] as Array<{ table: string; orders: string[]; limit: number | null; salaryMinGte?: number; select?: string }>,
  failTimes: 0,
}));

vi.mock("@supabase/supabase-js", () => {
  function from(table: string) {
    const filters: Array<[string, unknown]> = [];
    const q: { table: string; orders: string[]; limit: number | null; salaryMinGte?: number; select?: string } = {
      table, orders: [], limit: null,
    };
    let recorded = false;
    const run = () => {
      if (table.startsWith("jobs") && !recorded) { recorded = true; state.queries.push(q); }
      if (table.startsWith("jobs") && state.failTimes > 0) {
        state.failTimes -= 1;
        return { data: null, count: null, error: { code: "57014", message: "canceling statement due to statement timeout" } };
      }
      let data = (state.tables[table] || []).filter((r) => filters.every(([c, v]) => r[c] === v));
      if (q.salaryMinGte !== undefined) data = data.filter((r) => r.salary_min != null && r.salary_min >= q.salaryMinGte!);
      return { data, count: data.length, error: null };
    };
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") return (res: any, rej: any) => Promise.resolve(run()).then(res, rej);
        if (prop === "select") return (cols: string) => ((q.select = String(cols)), b);
        if (prop === "order") return (c: string) => (q.orders.push(c), b);
        if (prop === "limit") return (n: number) => ((q.limit = n), b);
        if (prop === "not") return (c: string) => (/salary_min/.test(String(c)) && (q.salaryMinGte = 0), b);
        if (prop === "gte") return (c: string, v: unknown) => (/salary_min/.test(String(c)) ? (q.salaryMinGte = Number(v)) : b, b);
        if (prop === "or") return () => b;
        if (prop === "eq") return (c: string, v: unknown) => (filters.push([c, v]), b);
        if (prop === "in") return () => b;
        if (prop === "maybeSingle" || prop === "single") return async () => ({ data: run().data?.[0] ?? null, error: null });
        return () => b;
      },
    });
    return b;
  }
  const client = {
    auth: { getUser: async () => ({ data: { user: null }, error: { message: "invalid" } }) },
    from,
    rpc: async () => ({ data: { allowed: true, retry_after: 0, current_count: 1 }, error: null }),
  };
  return { createClient: () => client };
});

vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

const mk = (n: number, salary_min: number | null) => ({
  id: `00000000-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`,
  title: `Role ${n}`, company: "Acme", location: "Remote", category: "engineering",
  remote: true, remote_scope: "worldwide", country_code: "US", job_type: "full-time", verified: n % 2 === 0,
  posted_at: new Date(Date.UTC(2026, 11, 8, 12, 0) - n * 3600e3).toISOString(), created_at: new Date().toISOString(),
  salary_min, salary_max: salary_min ? salary_min + 20000 : null, currency: "USD", salary_period: "yearly",
  top_keywords: [], company_id: "co_1", status: "active", is_active: true,
});

const req = (url: string) => new Request(url, { headers: {} });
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
  state.queries = [];
  state.failTimes = 0;
  state.tables = {
    jobs: [mk(1, 50000), mk(2, 120000), mk(3, null)],
    jobs_public: [mk(1, 50000), mk(2, 120000), mk(3, null)],
    subscriptions: [],
  };
});

const get = (qs: string) => search(req(`http://localhost/api/jobs/search?${qs}`));

describe("salary filter: existence probe", () => {
  it("a salary filter that matches nothing answers an empty page without the ordered query", async () => {
    const res = await get("salary_min=1000000&pageSize=4");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.jobs).toEqual([]);
    expect(body.hasNextPage).toBe(false);
    expect(body.totalCount).toBeNull();
    // exactly one statement: the probe, ordered by the filtered column so the index can serve it
    expect(state.queries).toHaveLength(1);
    expect(state.queries[0].orders).toEqual(["salary_min"]);
    expect(state.queries[0].limit).toBe(1);
    expect(state.queries[0].salaryMinGte).toBe(1000000);
    // the ordered page query never ran
    expect(state.queries.some((q) => q.orders.includes("posted_at"))).toBe(false);
  });

  it("a salary filter that matches rows still runs the ordered page query", async () => {
    const res = await get("salary_min=50000&pageSize=4");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.jobs.length).toBe(2);
    expect(state.queries).toHaveLength(2);
    expect(state.queries[0].orders).toEqual(["salary_min"]); // probe
    expect(state.queries[1].orders).toEqual(["verified", "posted_at", "id"]); // the real page query
  });

  it("a probe that fails falls through to the normal path instead of reporting an empty page", async () => {
    state.failTimes = 1; // the probe is the first statement and it times out
    const res = await get("salary_min=50000&pageSize=4");
    expect(res.status).toBe(200);
    const body = await res.json();
    // the page query ran and returned the rows it has; a probe failure is never turned into a zero
    expect(state.queries).toHaveLength(2);
    expect(state.queries[1].orders).toEqual(["verified", "posted_at", "id"]);
    expect(body.jobs.length).toBeGreaterThan(0);
  });

  it("a request without a salary filter runs no probe", async () => {
    const res = await get("pageSize=4");
    expect(res.status).toBe(200);
    expect(state.queries).toHaveLength(1);
    expect(state.queries[0].orders).toEqual(["verified", "posted_at", "id"]);
  });
});
