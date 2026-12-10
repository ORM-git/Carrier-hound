// Owner 10 Dec: a failed search may not answer "0 jobs". Every degraded body on this route carries no total at
// all, and a genuine empty result still reports its zero honestly - both directions, or the fix is not done.
// (harness copied from guestTimeoutFallback.test.ts)
import { readFileSync } from "node:fs";
import { describe, expect, it, vi, beforeAll, beforeEach } from "vitest";

const state = vi.hoisted(() => ({
  tables: {} as Record<string, any[]>,
  queries: [] as Array<{ table: string; orders: string[]; limit: number | null }>,
  failAlways: false,
}));

vi.mock("@supabase/supabase-js", () => {
  function from(table: string) {
    const filters: Array<[string, unknown]> = [];
    const q = { table, orders: [] as string[], limit: null as number | null };
    let recorded = false;
    const run = () => {
      if (table.startsWith("jobs") && !recorded) { recorded = true; state.queries.push(q); }
      if (table.startsWith("jobs") && state.failAlways) {
        return { data: null, count: null, error: { code: "57014", message: "canceling statement due to statement timeout" } };
      }
      const data = (state.tables[table] || []).filter((r) => filters.every(([c, v]) => r[c] === v));
      return { data, count: data.length, error: null };
    };
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") return (res: any, rej: any) => Promise.resolve(run()).then(res, rej);
        if (prop === "select") return () => b;
        if (prop === "order") return (c: string) => (q.orders.push(c), b);
        if (prop === "limit") return (n: number) => ((q.limit = n), b);
        if (prop === "or") return () => b;
        if (prop === "gte") return () => b;
        if (prop === "eq") return (c: string, v: unknown) => (filters.push([c, v]), b);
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

const mk = (n: number) => ({
  id: `00000000-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`, title: `Role ${n}`, company: "Acme", location: "Remote",
  category: "engineering", remote: true, remote_scope: "worldwide", country_code: "US", job_type: "full-time", verified: true,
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

beforeEach(() => {
  state.queries = [];
  state.failAlways = false;
  state.tables = { jobs: [mk(1), mk(2), mk(3), mk(4), mk(5)], jobs_public: [mk(1), mk(2), mk(3), mk(4), mk(5)], subscriptions: [] };
});

const get = (qs: string) => search(new Request(`http://localhost/api/jobs/search?${qs}`));

describe("a failed search carries no total", () => {
  it("every query timing out answers 503 with totalCount null, never 0", async () => {
    state.failAlways = true;
    const res = await get("pageSize=4");
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body.degraded).toBe(true);
    expect(body.jobs).toEqual([]);
    expect(body.totalCount).toBeNull();
  });

  it("a genuine empty result still reports zero honestly", async () => {
    const res = await get("level=senior&experience=3-5&pageSize=10");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.degraded).toBeUndefined();
    expect(body.totalCount).toBe(0);
    expect(body.totalCountScope).toBe("matched");
  });

  it("no degraded body in the route claims a total", () => {
    const src = readFileSync("src/app/api/jobs/search/route.ts", "utf8");
    for (const line of src.split("\n")) {
      if (/degraded:\s*true/.test(line)) expect(line).not.toMatch(/totalCount:\s*0/);
    }
  });
});
