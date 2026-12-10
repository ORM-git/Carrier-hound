import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { openFeedSession } from "@/lib/pagination/feedSession";
import { searchBinding } from "@/lib/pagination/searchSessionWire";

// A signed continuation page (page 2+) fetches its rows by id before any branch runs. That fetch used to be the
// one unbounded await left in the route: no deadline, no signal, so a slow query there was a request with no
// status at all. This test proves it carries the request signal and is cancelled rather than abandoned.

const state = vi.hoisted(() => ({
  users: {} as Record<string, { id: string; email: string; user_metadata: Record<string, unknown> }>,
  tables: {} as Record<string, any[]>,
  delayMs: 0,
  queries: 0,
  hangJobs: false,
  timeoutJobs: false,
  aborted: 0,
  jobsQueries: 0,
  jobsSignals: [] as AbortSignal[],
}));

vi.mock("@supabase/supabase-js", () => {
  function from(table: string) {
    let lim: number | null = null;
    let rng: [number, number] | null = null;
    let signal: AbortSignal | null = null;
    let inCol: string | null = null;
    let inVals: any[] | null = null;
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
      if (inCol && inVals) data = data.filter((r) => inVals!.includes(r[inCol!]));
      const total = data.length;
      if (rng) data = data.slice(rng[0], rng[1] + 1);
      else if (lim !== null) data = data.slice(0, lim);
      return { data, count: total, error: null };
    };
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") return (res: any, rej: any) => Promise.resolve(run()).then(res, rej);
        if (prop === "abortSignal") return (s: AbortSignal) => ((signal = s), isJobs && state.jobsSignals.push(s), b);
        if (prop === "limit") return (n: number) => ((lim = n), b);
        if (prop === "in") return (col: string, vals: any[]) => ((inCol = col), (inVals = vals), b);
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

const SECRET = "test-only-feed-session-secret-0123456789abcdef";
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
    SEARCH_STABLE_PAGINATION_ENABLED: "true",
    FEED_SESSION_SECRET: SECRET,
  });
  search = (await import("@/app/api/jobs/search/route")).GET;
}, 60000);

beforeEach(() => {
  state.queries = 0;
  state.jobsQueries = 0;
  state.jobsSignals = [];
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

describe("a signed continuation page bounds its own id fetch", () => {
  const PAGE = 2;
  const SIZE = 3;
  const url = () => `http://localhost/api/jobs/search?page=${PAGE}&pageSize=${SIZE}&sortBy=newest&cursor=placeholder`;

  // The route binds a continuation to the reader, tier, params and page size; sign with the same values it will compute.
  async function continuation(orderedIds: string[]) {
    const params = new URL(url()).searchParams;
    const binding = searchBinding(params, null, "guest", SIZE);
    const s = await openFeedSession({ orderedIds, binding, secret: SECRET, pageSize: SIZE, now: Date.now(), moreBeyondCap: false });
    return s.continuation[0]; // page 2's ids
  }

  it("sends the id fetch with the request signal, and answers normally when it is in budget", async () => {
    const ordered = state.tables.jobs.slice(0, 6).map((r: any) => r.id);
    const ids = ordered.slice(SIZE); // page 2
    const token = await continuation(ordered);
    const res = await search(new Request(url(), { headers: { "x-search-session": token } }));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.jobs.map((j: any) => j.id)).toEqual(ids);
    // The first jobs read of a continuation page is the by-id fetch, and it now carries a live signal.
    expect(state.jobsSignals.length).toBeGreaterThanOrEqual(1);
    expect(state.jobsSignals[0].aborted).toBe(false);
  });

  it("cancels an id fetch that hangs past the budget instead of leaving the request with no status", async () => {
    const ordered = state.tables.jobs.slice(0, 6).map((r: any) => r.id);
    const token = await continuation(ordered);
    process.env.SEARCH_QUERY_BUDGET_MS = "600";
    state.hangJobs = true; // only settles when cancelled
    const started = Date.now();
    const res = await search(new Request(url(), { headers: { "x-search-session": token } }));
    const elapsed = Date.now() - started;

    expect(res.status).toBe(503);
    expect((await res.json()).degraded).toBe(true);
    expect(state.aborted).toBeGreaterThan(0);
    expect(elapsed).toBeLessThan(2000);
  });
});
