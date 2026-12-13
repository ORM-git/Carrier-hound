import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { __setFeedNoCountForTests } from "@/lib/jobs/feedNoCount";
import { resetGuestRankedListStoreForTests } from "@/lib/jobs/guestRankedListCache";

// FEED_NO_COUNT (A6): the list read stops asking Postgres for a total, because on an unfiltered or salary-filtered
// browse the count is the whole 48-54s of the 503. This proves the flag removes the count from the request, answers
// totalCount null rather than 0, takes hasNextPage from the lookahead row (including a last page that is exactly
// full), and that with the flag off the request and the payload are exactly what they are today.

const state = vi.hoisted(() => ({
  users: {} as Record<string, { id: string; email: string; user_metadata: Record<string, unknown> }>,
  tables: {} as Record<string, any[]>,
  delayMs: 0,
  queries: 0,
  hangJobs: false,
  timeoutJobs: false,
  aborted: 0,
  failJobs: false,
  jobsQueries: 0,
  selectCounts: [] as (string | null)[],
}));

vi.mock("@supabase/supabase-js", () => {
  function from(table: string) {
    let lim: number | null = null;
    let rng: [number, number] | null = null;
    let signal: AbortSignal | null = null;
    const isJobs = table === "jobs" || table === "jobs_public";
    const run = async (): Promise<{ data: any[] | null; count: number | null; error: any }> => {
      state.queries += 1;
      if (state.failJobs && isJobs) return { data: null, count: null, error: { message: "injected failure", code: "XX000" } };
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
        if (prop === "select") return (_cols: string, opts?: { count?: string }) => (isJobs && state.selectCounts.push(opts?.count ?? null), b);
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
  state.failJobs = false;
  state.selectCounts = [];
  resetGuestRankedListStoreForTests();
  state.aborted = 0;
  state.hangJobs = false;
  state.timeoutJobs = false;
  state.delayMs = 0;
  delete process.env.SEARCH_ID_FIRST_PAGE_ENABLED;
  state.users = { "tok-in": { id: "u_in", email: "in@example.com", user_metadata: {} } };
  // No eligibility filter: this suite exercises the plain page read, not the window loop.
  const rows = Array.from({ length: 40 }, (_, i) => mk(i + 1, "IN"));
  state.tables = {
    jobs: rows,
    jobs_public: rows,
    user_preferences: [{ user_id: "u_in", locations: [], eligibility_filter: false, salary_currency: null }],
    subscriptions: [],
  };
});

describe("FEED_NO_COUNT stops the list read asking for a total", () => {
  const URL_ = "http://localhost/api/jobs/search?page=1&pageSize=3&sortBy=newest";
  afterEach(() => __setFeedNoCountForTests(null));

  it("requests no count at all and answers totalCount null, not 0", async () => {
    __setFeedNoCountForTests(true);
    const res = await search(req(URL_, "tok-in"));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.totalCount).toBeNull();
    expect(state.selectCounts.length).toBeGreaterThan(0);
    // Not one jobs read asked Postgres to count anything.
    expect(state.selectCounts.every((c) => c === null)).toBe(true);
  });

  it("takes hasNextPage from the lookahead row when there is another page", async () => {
    __setFeedNoCountForTests(true);
    const body = await (await search(req(URL_, "tok-in"))).json();
    expect(body.jobs).toHaveLength(3);
    expect(body.hasNextPage).toBe(true);
  });

  it("says hasNextPage false on a last page that is exactly full", async () => {
    __setFeedNoCountForTests(true);
    // Three rows and a page size of three: the page is full and nothing follows it. Guessing from "the page is
    // full" would claim another page here; the lookahead row is what makes it right.
    state.tables.jobs = state.tables.jobs.slice(0, 3);
    state.tables.jobs_public = state.tables.jobs;
    const body = await (await search(req(URL_, "tok-in"))).json();

    expect(body.jobs).toHaveLength(3);
    expect(body.hasNextPage).toBe(false);
    expect(body.hasMore).toBe(false);
    expect(body.totalCount).toBeNull();
  });

  it("with the flag off the request and the payload are today's", async () => {
    __setFeedNoCountForTests(false);
    const body = await (await search(req(URL_, "tok-in"))).json();
    expect(typeof body.totalCount).toBe("number");
    expect(state.selectCounts.some((c) => c !== null)).toBe(true);
  });

  it("a degraded answer carries totalCount null, never a false zero", async () => {
    state.failJobs = true; // the query errors; the route answers its degraded body
    // A distinct page size keeps this request off the shared response cache the tests above filled.
    const res = await search(req("http://localhost/api/jobs/search?page=1&pageSize=4&sortBy=newest", "tok-in"));
    const body = await res.json();
    expect(res.status).toBe(503);
    expect(body.degraded).toBe(true);
    expect(body.totalCount).toBeNull();
  });
});
