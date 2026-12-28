// Two loads of the same search URL must return the same first page: the same ids, in the same order. A reader who
// reloads is asking the same question twice, and the answer must not depend on whether one of the two loads happened to
// hit the statement timeout.
//
// Owner, 16 Dec, via main: healthy/healthy pairs were identical (0 of 25 positions different, five pairs) and every
// reshuffle in the record had a degraded read in it - 2 ids the healthy page did not have and 2 dropped. The ordering
// half of that was fixed when the verified-first retry stopped re-issuing in plain date order
// (companyOrderRoute.test.ts pins it). What this file pins is the other half: the statement-timeout LADDER
// (route.ts:1278-1281, and its eligibility twin at 1093-1095) re-issues with the same order and narrows posted_at. The
// narrowing is the fallback's whole mechanism, so the page it serves is the newest rows of a narrower population - but
// it must be the SAME order, and when every row is inside the window it must be the same page, id for id.
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";

const state = vi.hoisted(() => ({
  tables: {} as Record<string, any[]>,
  orders: [] as string[][],
  failFirstJobsQuery: 0,
}));

function applyOrders(rows: any[], orders: string[]) {
  const cmpPosted = (a: any, b: any) => String(b.posted_at ?? "").localeCompare(String(a.posted_at ?? ""));
  const cmpId = (a: any, b: any) => String(b.id).localeCompare(String(a.id));
  const out = [...rows];
  if (orders.includes("verified")) {
    out.sort((a, b) => (Number(Boolean(b.verified)) - Number(Boolean(a.verified))) || cmpPosted(a, b) || cmpId(a, b));
  } else {
    out.sort((a, b) => cmpPosted(a, b) || cmpId(a, b));
  }
  return out;
}

vi.mock("@supabase/supabase-js", () => {
  function from(table: string) {
    const filters: Array<[string, unknown]> = [];
    const q = { table, orders: [] as string[], limit: null as number | null, range: null as [number, number] | null, after: null as string | null };
    let recorded = false;
    const run = () => {
      if (table.startsWith("jobs") && !recorded) { recorded = true; state.orders.push([...q.orders]); }
      if (table.startsWith("jobs") && state.failFirstJobsQuery > 0) {
        state.failFirstJobsQuery -= 1;
        return { data: null, count: null, error: { code: "57014", message: "canceling statement due to statement timeout" } };
      }
      let rows = (state.tables[table] || []).filter((r) =>
        filters.every(([c, v]) => (Array.isArray(v) ? (v as any[]).includes(r[c]) : r[c] === v)));
      if (q.after) rows = rows.filter((r) => String(r.posted_at ?? "") >= String(q.after));
      const ordered = applyOrders(rows, q.orders);
      const data = q.range ? ordered.slice(q.range[0], q.range[1] + 1) : q.limit ? ordered.slice(0, q.limit) : ordered;
      return { data, count: ordered.length, error: null };
    };
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") return (res: any, rej: any) => Promise.resolve(run()).then(res, rej);
        if (prop === "select") return () => b;
        if (prop === "order") return (c: string) => (q.orders.push(c), b);
        if (prop === "limit") return (n: number) => ((q.limit = n), b);
        if (prop === "range") return (a: number, z: number) => ((q.range = [a, z]), b);
        if (prop === "gte") return (c: string, v: string) => { if (c === "posted_at") q.after = v; filters.push([c, v]); return b; };
        if (prop === "or") return () => b;
        if (prop === "eq") return (c: string, v: unknown) => (filters.push([c, v]), b);
        if (prop === "in") return (c: string, v: unknown[]) => (filters.push([c, v as any]), b);
        if (["neq", "is", "not", "lte", "gt", "lt"].includes(String(prop))) return () => b;
        if (prop === "maybeSingle" || prop === "single") return async () => ({ data: run().data?.[0] ?? null, error: null });
        return () => b;
      },
    });
    return b;
  }
  const client = {
    auth: { getUser: async () => ({ data: { user: null }, error: { message: "no session" } }) },
    from,
    rpc: async () => ({ data: { allowed: true, retry_after: 0, current_count: 1 }, error: null }),
  };
  return { createClient: () => client };
});

vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

const URL_ = "https://x.test/api/jobs/search?sortBy=newest&pageSize=25";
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
  state.orders = [];
  state.failFirstJobsQuery = 0;
  // Every row is inside the ladder's 30-day window, so the window cannot change the population and any difference
  // between the two loads is the ORDER - which is the thing this file is about.
  const jobs = Array.from({ length: 60 }, (_, i) => ({
    id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
    title: `Role ${i + 1}`, company: `Company ${i}`, company_id: `co_${i}`, companyGroupId: `grp_${i}`,
    location: "Remote", category: "finance", remote: true, remote_scope: "worldwide", country_code: "US",
    job_type: "full-time", verified: i % 3 === 0,
    posted_at: new Date(Date.now() - (i + 1) * 3600e3).toISOString(),
    created_at: new Date(Date.now() - (i + 1) * 3600e3).toISOString(),
    top_keywords: [], status: "active", is_active: true,
  }));
  state.tables = { jobs, jobs_public: jobs, subscriptions: [], user_preferences: [] };
});

describe("a page does not depend on whether its query timed out", () => {
  it("the same URL returns the same ids in the same order through the timeout ladder", async () => {
    const healthy = await (await search(new Request(URL_))).json();
    const healthyIds = (healthy.jobs || []).map((j: any) => j.id);
    expect(healthyIds.length).toBe(25);

    state.orders = [];
    state.failFirstJobsQuery = 1; // the first query times out; the ladder's windowed retry answers
    const degraded = await (await search(new Request(URL_))).json();
    const degradedIds = (degraded.jobs || []).map((j: any) => j.id);

    // Same page, id for id and in the same order. Every row is inside the window, so nothing but the path differs.
    expect(degradedIds).toEqual(healthyIds);
    // And the retry asked for the same order the healthy load asked for, rather than falling back to plain date order.
    expect(state.orders.length).toBeGreaterThan(0);
    expect(state.orders[0]).toEqual(state.orders[state.orders.length - 1]);
  });

  it("page 2 returns the second slice of the sorted corpus and shares no id with page 1", async () => {
    const exp = applyOrders(state.tables.jobs, ["posted_at"]).map((j) => j.id);
    const page1 = await (await search(new Request("https://x.test/api/jobs/search?sortBy=newest&pageSize=5&page=1"))).json();
    const page2 = await (await search(new Request("https://x.test/api/jobs/search?sortBy=newest&pageSize=5&page=2"))).json();
    const p1Ids = (page1.jobs || []).map((j: any) => j.id);
    const p2Ids = (page2.jobs || []).map((j: any) => j.id);
    expect(p1Ids).toEqual(exp.slice(0, 5));
    expect(p2Ids).toEqual(exp.slice(5, 10));
    expect(p2Ids.every((id: string) => !p1Ids.includes(id))).toBe(true);
  });
});
