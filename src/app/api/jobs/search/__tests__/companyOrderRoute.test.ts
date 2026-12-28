import { describe, it, expect, vi, beforeAll } from "vitest";
import { decodeCursor } from "@/lib/pagination/cursor";

// Two loads of the same search URL must return the same first page: the same ids, in the same order. A reader
// who reloads is asking the same question twice, and the answer must not depend on whether one of the two loads
// happened to hit the statement timeout.
//
// Today it does. On a 57014 the route retries in plain date order (route.ts:1117-1121) and then puts verified
// rows first inside that window in app code (route.ts:1271-1274). That is a different set of rows from the
// verified-first page the same URL returns when its first query succeeds: a verified job older than the newest
// page is on the page for one load and absent for the other.
//
// Written red first, on purpose. The fix is for the fallback to carry the same order as the primary
// (verified desc, posted_at desc nulls last, id desc); until it does, this test is the evidence that the order a
// reader sees is a property of the database's mood rather than of their request.

const state = vi.hoisted(() => ({
  tables: {} as Record<string, any[]>,
  orders: [] as string[][],
  timeouts: 0,
  failVerifiedTimes: 0,
}));

/** Sort the way PostgREST would for the orders the route actually asked for, so the two paths can differ. */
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
    const q = { table, orders: [] as string[], limit: null as number | null, range: null as [number, number] | null };
    let recorded = false;
    const run = () => {
      if (table.startsWith("jobs") && !recorded) { recorded = true; state.orders.push([...q.orders]); }
      // A transient timeout: the first verified-order query of this load fails, the retry succeeds. A persistent
      // timeout is a different case (the ladder ends in a windowed page or a 503) and is covered elsewhere.
      if (table.startsWith("jobs") && state.failVerifiedTimes > 0 && q.orders.includes("verified")) {
        state.failVerifiedTimes--;
        state.timeouts++;
        return { data: null, count: null, error: { code: "57014", message: "canceling statement due to statement timeout" } };
      }
      const rows = (state.tables[table] || []).filter((r) =>
        filters.every(([c, v]) => (Array.isArray(v) ? (v as any[]).includes(r[c]) : r[c] === v)));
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
        if (prop === "or") return () => b;
        if (prop === "eq") return (c: string, v: unknown) => (filters.push([c, v]), b);
        if (prop === "in") return (c: string, v: unknown[]) => (filters.push([c, v as any]), b);
        if (["neq", "is", "not", "gte", "lte", "gt", "lt"].includes(String(prop))) return () => b;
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
    SEARCH_STABLE_PAGINATION_ENABLED: "true",
    FEED_SESSION_SECRET: "s".repeat(40),
  });
  search = (await import("@/app/api/jobs/search/route")).GET;
}, 60000);

// One company posts six of the newest jobs. The old cap kept three of them on the page and appended the rest to the
// end of that page, so the page stopped being a slice of one ordered set; a plain per-page filter would have made the
// deferred rows unreachable instead. The rank now lives in the order, so page 1 is a slice of one ordered set and
// every row is still served on a later page.
const mkJob = (n: number, hoursAgo: number, companyId: string, groupId: string) => ({
  id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
  title: `Role ${n}`, company: `Company ${companyId}`, company_id: companyId, companyGroupId: groupId,
  location: "Remote", category: "finance", remote: true, remote_scope: "worldwide", country_code: "US",
  job_type: "full-time", verified: false,
  posted_at: new Date(Date.UTC(2026, 11, 13, 6, 0) - hoursAgo * 3600e3).toISOString(),
  created_at: new Date(Date.UTC(2026, 11, 13, 6, 0) - hoursAgo * 3600e3).toISOString(),
  top_keywords: [], status: "active", is_active: true,
});

const seed = () => {
  const jobs: any[] = [];
  for (let i = 0; i < 6; i++) jobs.push(mkJob(i + 1, i + 1, "co_big", "grp_big"));
  for (let i = 0; i < 40; i++) jobs.push(mkJob(i + 100, i + 7, `co_${i}`, `grp_${i}`));
  state.tables = { jobs, jobs_public: jobs, subscriptions: [], user_preferences: [] };
  return jobs;
};

describe("diversity is a property of the order, not of the page", () => {
  it("fills page 1 with distinct companies instead of six rows of one company", async () => {
    seed();
    const res = await search(new Request(URL_));
    const body = await res.json();
    const served = body.jobs || [];

    expect(served).toHaveLength(25);
    // The point of the change: 25 rows, 25 different companies. Before it, one company held six of them and the
    // reader's first screen was that company's career page.
    expect(new Set(served.map((j: any) => j.companyGroupId)).size).toBe(25);
    expect(body.hasNextPage).toBe(true);
  });

  it("takes the cursor from the oldest row the page actually served", async () => {
    seed();
    const res = await search(new Request(URL_));
    const body = await res.json();
    const served = body.jobs || [];

    // The page is a slice of one ordered set, so its cursor is simply the oldest row in that slice. If a later step
    // ever reorders a page after its cursor is taken, this fails on the value rather than on a grep for a call.
    const oldest = served.reduce((a: any, b: any) => (String(a.postedAt) <= String(b.postedAt) ? a : b));
    const decoded = decodeCursor(body.nextCursor);
    expect(decoded).not.toBeNull();
    expect(decoded!.id).toBe(oldest.id);
    expect(decoded!.posted_at).toBe(oldest.postedAt);
  });

  it("serves every row exactly once across the walk", async () => {
    const jobs = seed();
    const res = await search(new Request(URL_));
    const first = await res.json();
    const tokens: string[] = first.session?.continuation ?? [];
    const seen: string[] = (first.jobs || []).map((j: any) => j.id);

    let cursor = first.nextCursor;
    // continuation holds one signed token per LATER page, so tokens[0] is page 2.
    for (let k = 0; k < tokens.length && cursor; k++) {
      const url = `${URL_}&cursor=${encodeURIComponent(cursor)}`;
      const page = await search(new Request(url, { headers: { "x-search-session": tokens[k] } }));
      const body = await page.json();
      seen.push(...(body.jobs || []).map((j: any) => j.id));
      cursor = body.nextCursor ?? null;
    }

    // Nothing deferred, nothing dropped, nothing served twice: the rank changed the order, not the membership.
    expect(seen).toHaveLength(jobs.length);
    expect(new Set(seen).size).toBe(jobs.length);
  });

  it("page 2 without a session token honours .range() and shares no id with page 1", async () => {
    const jobs = Array.from({ length: 12 }, (_, i) => mkJob(i + 1, i + 1, `co_${i}`, `grp_${i}`));
    state.tables = { jobs, jobs_public: jobs, subscriptions: [], user_preferences: [] };
    const exp = applyOrders(jobs, ["posted_at"]).map((j) => j.id);
    const page1 = await (await search(new Request("https://x.test/api/jobs/search?sortBy=newest&pageSize=5&page=1"))).json();
    const page2 = await (await search(new Request("https://x.test/api/jobs/search?sortBy=newest&pageSize=5&page=2"))).json();
    const p1Ids = (page1.jobs || []).map((j: any) => j.id);
    const p2Ids = (page2.jobs || []).map((j: any) => j.id);
    expect(p1Ids).toEqual(exp.slice(0, 5));
    expect(p2Ids).toEqual(exp.slice(5, 10));
    expect(p2Ids.every((id: string) => !p1Ids.includes(id))).toBe(true);
  });
});
