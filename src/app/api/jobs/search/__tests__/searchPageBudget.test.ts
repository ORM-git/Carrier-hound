import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// The plain (non-eligibility) page fetch stacks the same way: a first query, an estimated-count fallback, a
// verified-first retry and up to three narrower retries. This test proves that branch now shares the request
// budget, that the running query is cancelled rather than abandoned, that both passes of the id-first shape
// carry the signal, and that no retry starts once the budget is gone.

const state = vi.hoisted(() => ({
  users: {} as Record<string, { id: string; email: string; user_metadata: Record<string, unknown> }>,
  tables: {} as Record<string, any[]>,
  delayMs: 0,
  queries: 0,
  hangJobs: false,
  timeoutJobs: false,
  aborted: 0,
  jobsQueries: 0,
}));

vi.mock("@supabase/supabase-js", () => {
  function from(table: string) {
    let lim: number | null = null;
    let rng: [number, number] | null = null;
    let signal: AbortSignal | null = null;
    const isJobs = table === "jobs" || table === "jobs_public";
    const run = async (): Promise<{ data: any[] | null; count: number | null; error: any }> => {
      state.queries += 1;
      if (isJobs) state.jobsQueries += 1;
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
      // Only the jobs reads cost time; the setup reads stay instant so the budget starts at the first page query.
      if (state.delayMs && isJobs) await new Promise((r) => setTimeout(r, state.delayMs));
      if (state.timeoutJobs && isJobs) {
        // The measured shape: the query runs its full time and then answers 57014.
        return { data: null, count: null, error: { message: "canceling statement due to statement timeout", code: "57014" } };
      }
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
  state.jobsQueries = 0;
  state.aborted = 0;
  state.hangJobs = false;
  state.timeoutJobs = false;
  state.delayMs = 0;
  delete process.env.SEARCH_ID_FIRST_PAGE_ENABLED;
  state.users = { "tok-in": { id: "u_in", email: "in@example.com", user_metadata: {} } };
  // No eligibility filter: this suite exercises the plain page fetch, not the window loop.
  const rows = Array.from({ length: 40 }, (_, i) => mk(i + 1, "IN"));
  state.tables = {
    jobs: rows,
    jobs_public: rows,
    user_preferences: [{ user_id: "u_in", locations: [], eligibility_filter: false, salary_currency: null }],
    subscriptions: [],
  };
});

describe("the plain page fetch has the same request budget", () => {
  const URL_ = "http://localhost/api/jobs/search?page=1&pageSize=3&sortBy=newest";

  it("aborts a page query that hangs past the budget instead of only abandoning it", async () => {
    process.env.SEARCH_QUERY_BUDGET_MS = "300";
    state.hangJobs = true; // only settles when the caller cancels it
    const started = Date.now();
    const res = await search(req(URL_, "tok-in"));
    const elapsed = Date.now() - started;
    const body = await res.json();

    expect(res.status).toBe(503);
    expect(body.degraded).toBe(true);
    expect(body.jobs).toEqual([]);
    // The signal reached the query: it was cancelled, not left running to the statement timeout.
    expect(state.aborted).toBeGreaterThan(0);
    expect(elapsed).toBeLessThan(2000);
  });

  it("carries the same signal through both passes of the id-first shape", async () => {
    process.env.SEARCH_QUERY_BUDGET_MS = "300";
    process.env.SEARCH_ID_FIRST_PAGE_ENABLED = "true";
    state.hangJobs = true; // the id pass itself never answers
    const started = Date.now();
    const res = await search(req(URL_, "tok-in"));
    const elapsed = Date.now() - started;
    const body = await res.json();

    expect(res.status).toBe(503);
    expect(body.degraded).toBe(true);
    expect(state.aborted).toBeGreaterThan(0);
    expect(elapsed).toBeLessThan(2000);
  });

  // The budget floor is 500ms, so these use 600 and make the first query overrun it.
  it("does not start the timeout ladder when the first query already spent the budget", async () => {
    process.env.SEARCH_QUERY_BUDGET_MS = "600";
    state.timeoutJobs = true; // every query answers 57014 after 700ms
    state.delayMs = 700;
    const started = Date.now();
    const res = await search(req(URL_, "tok-in"));
    const elapsed = Date.now() - started;

    expect(res.status).toBe(503);
    expect((await res.json()).degraded).toBe(true);
    // Exactly one page query: the 30-day ladder rung never starts.
    expect(state.jobsQueries).toBe(1);
    expect(elapsed).toBeLessThan(1600);
  });

  it("does not start the estimated-count fallback when the first query already spent the budget", async () => {
    process.env.SEARCH_QUERY_BUDGET_MS = "600";
    state.timeoutJobs = true;
    state.delayMs = 700;
    // A filtered request with no query asks for an exact count first: that is the path with the 57014 -> estimated
    // fallback, and the fallback is what the budget has to refuse.
    const started = Date.now();
    const res = await search(req(`${URL_}&category=engineering`, "tok-in"));
    const elapsed = Date.now() - started;

    expect(res.status).toBe(503);
    expect((await res.json()).degraded).toBe(true);
    expect(state.jobsQueries).toBe(1);
    expect(elapsed).toBeLessThan(1600);
  });

  it("keeps the whole fetch inside the budget plus one query", async () => {
    process.env.SEARCH_QUERY_BUDGET_MS = "600";
    state.timeoutJobs = true; // every query answers 57014 after 400ms
    state.delayMs = 400;
    const started = Date.now();
    const res = await search(req(URL_, "tok-in"));
    const elapsed = Date.now() - started;

    expect(res.status).toBe(503);
    expect((await res.json()).degraded).toBe(true);
    expect(state.jobsQueries).toBeLessThanOrEqual(2);
    expect(elapsed).toBeLessThan(1600);
  });

  it("still fills the page when the budget is generous", async () => {
    process.env.SEARCH_QUERY_BUDGET_MS = "8000";
    const res = await search(req(URL_, "tok-in"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.jobs.length).toBe(3);
    expect(body.degraded).toBeUndefined();
  });
});
