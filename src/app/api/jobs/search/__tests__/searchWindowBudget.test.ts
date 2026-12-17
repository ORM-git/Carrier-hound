import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { SEARCH_LADDER_FLOOR_MS } from "@/lib/api/responseDeadline";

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

describe("the search window loop has a total budget", () => {
  it("gives up inside the budget and returns the degraded body instead of walking every window", async () => {
    process.env.SEARCH_QUERY_BUDGET_MS = "400";
    state.delayMs = 150; // every query costs real time; the budget is 400ms
    const started = Date.now();
    const res = await search(req("http://localhost/api/jobs/search?page=1&pageSize=3&sortBy=newest", "tok-in"));
    const elapsed = Date.now() - started;
    const body = await res.json();

    expect(res.status).toBe(503);
    expect(body.degraded).toBe(true);
    expect(body.jobs).toEqual([]);
    // The deadline is checked between queries, so it can overshoot by at most one query's duration: 400ms of
    // budget plus one 150ms round trip plus the pre-loop reads. What matters is that it does not walk all five
    // windows, which would be several times this.
    expect(elapsed).toBeLessThan(1500);
    // With a generous budget the same request answers 200 with India rows (second test), so the 503 above is the
    // budget firing, not the fixture being empty.
  });

  it("aborts a query that hangs past the budget instead of only abandoning it", async () => {
    const BUDGET_MS = 300;
    process.env.SEARCH_QUERY_BUDGET_MS = String(BUDGET_MS);
    state.hangJobs = true; // the salary-shaped query: never answers until it is cancelled
    const started = Date.now();
    const res = await search(req("http://localhost/api/jobs/search?page=1&pageSize=3&sortBy=newest", "tok-in"));
    const elapsed = Date.now() - started;
    const body = await res.json();

    expect(res.status).toBe(503);
    expect(body.degraded).toBe(true);
    // The abort fired: the query was cancelled, not left running to the statement timeout.
    expect(state.aborted).toBeGreaterThan(0);
    // Contract change (18 Dec), stated so it can be checked against the diff rather than read as a loosened bound.
    // OLD: a hanging query cost the scan budget alone, about 350ms, because every read issued after the budget carried
    // the scan's already-fired signal and was refused at once. That is also why the ladder's floor read could never run
    // at all, and this assertion was quietly holding that failure in place.
    // NEW: a hanging query costs the scan budget plus the ladder floor, because the floor read is the only read that can
    // still produce rows and it now carries its own SEARCH_LADDER_FLOOR_MS bound. That total sits inside the windowed
    // reserve by construction: at production numbers the scan budget expires at 4,300, the floor runs to 5,800, and the
    // send has 700 to land on the 6,500 deadline. A floor that shortens itself under time pressure is not a bound.
    // The margin is measured rather than round: three runs on this fixture answered at 2,002 / 2,004 / 2,003ms with a
    // 300ms budget and a 1,500ms floor, so the pre-loop reads and the abort round trip cost about 200ms. 300 is that
    // measurement plus 100ms of headroom, and it still fails if the floor starts spending a second read's worth of time.
    expect(elapsed).toBeLessThan(BUDGET_MS + SEARCH_LADDER_FLOOR_MS + 300);
  });

  it("still fills the page when the budget is generous", async () => {
    process.env.SEARCH_QUERY_BUDGET_MS = "8000";
    state.delayMs = 0;
    const res = await search(req("http://localhost/api/jobs/search?page=1&pageSize=3&sortBy=newest", "tok-in"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.jobs.every((r: any) => r.country === "IN")).toBe(true);
  });
});
