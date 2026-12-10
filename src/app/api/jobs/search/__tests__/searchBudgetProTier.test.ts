import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// A Pro search is slow but completes; an 8s budget turned it into an error. Pro gets SEARCH_QUERY_BUDGET_PRO_MS
// (default 45000), everyone else keeps SEARCH_QUERY_BUDGET_MS (default 8000).
// The eligibility window loop can stack a first window, an estimated-count fallback and up to three narrower
// retries, and every one of those is a round trip to a slow query. With no total budget the worst case is
// unbounded and the caller gets no status code at all. This test proves the branch now gives up on time and
// returns the same degraded body the recommended route returns, instead of walking every window.

const state = vi.hoisted(() => ({
  users: {} as Record<string, { id: string; email: string; user_metadata: Record<string, unknown> }>,
  tables: {} as Record<string, any[]>,
  delayMs: 0,
  queries: 0,
  hangJobs: false,
  aborted: 0,
  isPro: false,
}));

vi.mock("@/lib/billing/serverEntitlement", async (orig) => ({
  ...(await orig<any>()),
  getServerEntitlement: async () => ({ isPro: state.isPro, status: state.isPro ? "active" : "none", planName: state.isPro ? "Pro" : "Free Tier" }),
}));

vi.mock("@supabase/supabase-js", () => {
  function from(table: string) {
    let lim: number | null = null;
    let rng: [number, number] | null = null;
    let signal: AbortSignal | null = null;
    const isJobs = table === "jobs" || table === "jobs_public";
    const run = async (): Promise<{ data: any[] | null; count: number | null; error: any }> => {
      state.queries += 1;
      if (state.hangJobs && isJobs) {
        // A query that never answers on its own. It only settles when the caller aborts it, which is the claim
        // that matters: the database stops working on it, the route does not merely stop waiting.
        return new Promise<{ data: any[] | null; count: number | null; error: any }>((resolve) => {
          if (!signal) return; // no abort was wired: the request would hang forever, which the test must catch
          const cancelled = () => {
            state.aborted += 1;
            resolve({ data: null, count: null, error: { message: "canceling statement due to statement timeout", code: "57014" } });
          };
          // The signal may already have fired for an earlier query in the same request.
          if (signal.aborted) cancelled();
          else signal.addEventListener("abort", cancelled, { once: true });
        });
      }
      if (state.delayMs) await new Promise((r) => setTimeout(r, state.delayMs));
      let data = [...(state.tables[table] || [])];
      const total = data.length;
      if (rng) data = data.slice(rng[0], rng[1] + 1);
      else if (lim !== null) data = data.slice(0, lim);
      return { data, count: total, error: null };
    };
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") return (res: any, rej: any) => Promise.resolve(run()).then(res, rej);
        if (prop === "abortSignal") return (s: AbortSignal) => ((signal = s), b);
        if (prop === "limit") return (n: number) => ((lim = n), b);
        if (prop === "range") return (a: number, z: number) => ((rng = [a, z]), b);
        if (prop === "maybeSingle" || prop === "single") return async () => ({ data: (await run()).data?.[0] ?? null, error: null });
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
  state.queries = 0;
  state.aborted = 0;
  state.hangJobs = false;
  state.delayMs = 0;
  state.isPro = false;
  delete process.env.SEARCH_QUERY_BUDGET_MS;
  delete process.env.SEARCH_QUERY_BUDGET_PRO_MS;
  state.users = { "tok-in": { id: "u_in", email: "in@example.com", user_metadata: {} } };
  // 700 ineligible rows first: without a budget this walks all 5 windows (5 x 101 rows).
  const rows = [...Array.from({ length: 700 }, (_, i) => mk(i + 1, "US")), ...Array.from({ length: 5 }, (_, i) => mk(i + 701, "IN"))];
  state.tables = {
    jobs: rows,
    jobs_public: rows,
    user_preferences: [{ user_id: "u_in", locations: ["India"], eligibility_filter: true, salary_currency: null }],
    subscriptions: [],
  };
});

describe("the search budget is per tier", () => {
  const URL_ = "http://localhost/api/jobs/search?page=1&pageSize=3&sortBy=newest";

  it("a Pro search that takes longer than the free budget is served, not cut", async () => {
    process.env.SEARCH_QUERY_BUDGET_MS = "300"; // free budget
    process.env.SEARCH_QUERY_BUDGET_PRO_MS = "5000"; // Pro budget
    state.isPro = true;
    state.delayMs = 150; // several queries, well over 300ms in total, well under 5000ms
    const res = await search(req(URL_, "tok-in"));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.degraded).not.toBe(true);
    expect(body.isPro).toBe(true);
    // It kept scanning windows well past 300ms of wall clock (150ms per query, five windows), which the free
    // budget would have cut after two or three queries.
    expect(state.queries).toBeGreaterThanOrEqual(5);
  });

  it("the same request for a non-Pro user is still cut at the free budget", async () => {
    process.env.SEARCH_QUERY_BUDGET_MS = "300";
    process.env.SEARCH_QUERY_BUDGET_PRO_MS = "5000";
    state.isPro = false;
    state.delayMs = 150;
    const res = await search(req(URL_, "tok-in"));
    expect(res.status).toBe(503);
    expect((await res.json()).degraded).toBe(true);
  });

  it("a Pro query that hangs is still aborted, at the Pro budget", async () => {
    process.env.SEARCH_QUERY_BUDGET_MS = "100";
    process.env.SEARCH_QUERY_BUDGET_PRO_MS = "600";
    state.isPro = true;
    state.hangJobs = true;
    const started = Date.now();
    const res = await search(req(URL_, "tok-in"));
    const elapsed = Date.now() - started;
    expect(res.status).toBe(503);
    expect(state.aborted).toBeGreaterThan(0);
    expect(elapsed).toBeGreaterThanOrEqual(500); // not cut at the free 100ms
    expect(elapsed).toBeLessThan(3000);
  });
});
