import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";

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
      const rows = (state.tables[table] || []).filter((r) => filters.every(([c, v]) => r[c] === v));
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
        if (["neq", "in", "is", "not", "gte", "lte", "gt", "lt"].includes(String(prop))) return () => b;
        if (prop === "maybeSingle" || prop === "single") return async () => ({ data: run().data?.[0] ?? null, error: null });
        return () => b;
      },
    });
    return b;
  }
  const client = {
    auth: { getUser: async (t: string) => ({ data: { user: t === "tok-in" ? { id: "u_in", email: "in@example.com" } : null }, error: null }) },
    from,
    rpc: async () => ({ data: { allowed: true, retry_after: 0, current_count: 1 }, error: null }),
  };
  return { createClient: () => client };
});

vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

const mk = (n: number, verified: boolean, hoursAgo: number) => ({
  id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
  title: `Role ${n}`, company: `Company ${n}`, location: "Remote", category: "engineering",
  remote: true, remote_scope: "worldwide", country_code: "US", job_type: "full-time", verified,
  posted_at: new Date(Date.UTC(2026, 11, 13, 6, 0) - hoursAgo * 3600e3).toISOString(),
  created_at: new Date(Date.UTC(2026, 11, 13, 6, 0) - hoursAgo * 3600e3).toISOString(),
  top_keywords: [], company_id: `co_${n}`, status: "active", is_active: true,
});

const URL_ = "https://x.test/api/jobs/search?sortBy=match&pageSize=25";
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
  state.timeouts = 0;
  state.failVerifiedTimes = 0;
  // Thirty unverified jobs, newest first, plus one verified job older than all of them: on the verified-first
  // order it leads the page, on the plain date order it is not on page 1 at all.
  const jobs = Array.from({ length: 30 }, (_, i) => mk(i + 1, false, i + 1));
  jobs.push(mk(99, true, 24 * 5));
  state.tables = { jobs, jobs_public: jobs, subscriptions: [], user_preferences: [] };
});

// The route requires a session now (owner, 13 Dec), so both loads are made by one signed-in reader with eligibility
// off: the subject is that two loads of the same URL agree, not who is reading.
const load = async () => {
  const r = await search(new Request(`${URL_}&eligibility=off`, { headers: { Authorization: "Bearer tok-in" } }));
  const body = await r.json();
  return { status: r.status, ids: (body.jobs || []).map((j: any) => j.id) as string[], body };
};

describe("two loads of the same search URL", () => {
  it("return the same first page when the second load hits the statement timeout", async () => {
    const first = await load();
    state.failVerifiedTimes = 1; // the second load's verified-first query times out once, then its retry succeeds
    const second = await load();

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    // The timeout really happened, so this is the fallback being compared and not a quiet no-op.
    expect(state.timeouts).toBeGreaterThan(0);

    // The property: the same ids in the same order. The diff names the difference, because "the first page
    // differs" and "the verified job leads one page and is absent from the other" are different evidence.
    expect(second.ids).toEqual(first.ids);
  });

  it("return the same first page when the FIRST load hits the timeout", async () => {
    // The other direction: a fix that makes the fallback match the primary only when the fallback runs second is
    // a fix that happens to work. Whichever load times out, the two pages must agree.
    state.failVerifiedTimes = 1;
    const first = await load();
    const second = await load();

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(state.timeouts).toBeGreaterThan(0);
    expect(first.ids).toEqual(second.ids);
  });

  it("and both of those pages are the primary's page, not a different population", async () => {
    // Guards the shape of the fix rather than only its consistency: the page both loads return has to be the one
    // the verified-first order produces, with the older verified job on it. If the fallback were made to match the
    // primary by dropping the verified job from both, the two tests above would pass and the feed would be wrong.
    const clean = await load();
    state.failVerifiedTimes = 1;
    const afterTimeout = await load();

    expect(afterTimeout.ids).toEqual(clean.ids);
    expect(clean.ids[0]).toBe("00000000-0000-4000-8000-000000000099"); // the older verified job leads
  });

  it("page 2 returns the second slice of the sorted corpus and shares no id with page 1", async () => {
    const exp = applyOrders(state.tables.jobs, ["verified", "posted_at", "id"]).map((j) => j.id);
    const getPage = async (page: number) => {
      const r = await search(new Request(`https://x.test/api/jobs/search?sortBy=match&pageSize=5&page=${page}&eligibility=off`, {
        headers: { Authorization: "Bearer tok-in" },
      }));
      return ((await r.json()).jobs || []).map((j: any) => j.id) as string[];
    };
    const p1Ids = await getPage(1);
    const p2Ids = await getPage(2);
    expect(p1Ids).toEqual(exp.slice(0, 5));
    expect(p2Ids).toEqual(exp.slice(5, 10));
    expect(p2Ids.every((id) => !p1Ids.includes(id))).toBe(true);
  });
});
