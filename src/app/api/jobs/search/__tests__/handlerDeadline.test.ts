// 18 Dec: the 6.6-7.3s 503s carried no Server-Timing and no rows, which meant the wrapper's timer answered while the
// handler was still waiting inside one statement. The handler now races its whole body against the request deadline and
// answers it itself: with rows accumulated it serves them as a partial page that says why it stopped, and with nothing
// accumulated it says which bound fired. The wrapper keeps a 500ms grace and is a backstop, not the answer.
// Scaffolding (the mocked client and the row shape) is the ladder file's, so the two prove the same branch.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { __setFeedNoCountForTests } from "@/lib/jobs/feedNoCount";
import {
  DEFAULT_RESPONSE_DEADLINE_MS,
  SEARCH_LADDER_FLOOR_MS,
  SEARCH_SEND_RESERVE_MS,
  SEARCH_WINDOWED_RESERVE_MS,
  resolveWindowedBudgetMs,
} from "@/lib/api/responseDeadline";

// The page this file asks for is pageSize 25 with a location filter, so the windowed scan reads max(pageSize, 100) rows
// per window and asks for one more than that to learn whether anything is behind it. That limit is the shape that
// identifies a window query: nothing else on this route reads the jobs table with a keyset cursor and a limit of 101.
const SCAN_SIZE = 100;
const WINDOW_LIMIT = SCAN_SIZE + 1;

const state = vi.hoisted(() => ({ windows: 0, firstRows: 0, inCity: 0, firstDelayMs: 20, slowFromWindow: 0, slowMs: 2500 }));

vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));
vi.mock("@supabase/supabase-js", () => {
  const row = (i: number, location: string) => ({
    id: `row-${i}`,
    title: `Engineer ${i}`,
    company: `Employer ${i}`,
    company_id: null,
    location,
    remote: false,
    remote_scope: null,
    remote_eligibility: null,
    job_type: "full-time",
    salary_text: null,
    salary_min: null,
    salary_max: null,
    salary_period: null,
    currency: null,
    first_seen_at: "2026-12-17T10:00:00.000Z",
    last_seen_at: "2026-12-17T10:00:00.000Z",
    posted_at: "2026-12-17T10:00:00.000Z",
    created_at: "2026-12-17T10:00:00.000Z",
    status: "active",
    is_active: true,
    category: "engineering",
    country: "India",
    country_code: "IN",
    verified: true,
    apply_url: "https://example.invalid/apply",
    logo_url: null,
    description: "Build things.",
    skills: [],
  });
  function from(table: string) {
    const chain: { limit?: unknown } = {};
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") return (res: any) => {
          if (!table.startsWith("jobs")) return Promise.resolve({ data: [], count: 0, error: null }).then(res);
          // A window is identified by its SHAPE, not by its position: this route reads the jobs table several times for
          // one request (pre-work reads, the count, the ladder), so a counter over jobs calls cannot tell you which call
          // is the loop's - hanging the Nth call hangs a read outside the loop and proves nothing about carrying rows.
          const isWindow = chain.limit === WINDOW_LIMIT;
          if (isWindow) state.windows++;
          // A window that settles slowly, not one that never settles: production's shape is a statement that answers
          // after 4.75-6s, so the bound has to fire on a query that WOULD eventually answer.
          const slow = isWindow && state.slowFromWindow > 0 && state.windows >= state.slowFromWindow;
          // locationAdmitsRow decides in memory, so the city has to be in the row: the first `inCity` rows are in the
          // filter's city and the rest are somewhere else, which is how a window can return plenty of raw rows and
          // still leave the page short.
          const rows = Array.from({ length: state.firstRows }, (_, i) =>
            row(i + 1, i < state.inCity ? "Nashik, Maharashtra, India" : "San Francisco, California, USA"));
          const delay = slow ? state.slowMs : state.firstDelayMs;
          return new Promise((resolve) => setTimeout(() => resolve({ data: rows, count: rows.length, error: null }), delay)).then(res);
        };
        if (prop === "maybeSingle" || prop === "single") return async () => ({ data: null, error: null });
        return (value?: unknown) => { if (prop === "limit") chain.limit = value; return b; };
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

let GET: (r: Request) => Promise<Response>;
const URL_SF = "http://localhost/api/jobs/search?page=1&pageSize=25&location=Nashik&country_code=IN&jobType=full-time";

// The clock this file runs on. The bounds the route derives from it, with the production reserve arithmetic:
//   scan budget  = max(400, DEADLINE_MS - 2,200)          = 400ms   (the windowed branch's own budget)
//   scan windows = DEADLINE_MS - SEARCH_SEND_RESERVE_MS   = 1,300ms (the loop's handler deadline)
//   handler race = DEADLINE_MS                            = 2,000ms (handleSearch's own race)
//   wrapper      = DEADLINE_MS + 500                      = 2,500ms (the backstop)
// Each test asserts where its answer landed inside that chain, so the assertion names the bound that answered.
const DEADLINE_MS = 2000;

beforeAll(async () => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    NEXT_PUBLIC_BILLING_ENABLED: "true",
    __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
    // A configured budget far above the ceiling, so the scan's derived budget is the clamped floor (400ms) and the
    // deadline is what the loop is actually waiting on.
    SEARCH_QUERY_BUDGET_MS: "60000",
    JOBS_SEARCH_RESPONSE_DEADLINE_MS: String(DEADLINE_MS),
  });
  // The count flag OFF, so a cut page's totalCount is a real assertion: with the flag on it is null whatever the page
  // did, and "no total on a cut page" would pass for a reason that has nothing to do with being cut.
  __setFeedNoCountForTests(false);
  GET = (await import("@/app/api/jobs/search/route")).GET;
}, 30000);

beforeEach(() => {
  state.windows = 0;
  state.firstRows = 0;
  state.inCity = 0;
  state.firstDelayMs = 20;
  state.slowFromWindow = 0;
});
afterAll(() => {
  __setFeedNoCountForTests(null);
  delete process.env.JOBS_SEARCH_RESPONSE_DEADLINE_MS;
  delete process.env.SEARCH_QUERY_BUDGET_MS;
});

describe("the handler answers its own deadline", () => {
  // The three constants the chain above is built from. Pinned here rather than typed as numbers so a change to any of
  // them moves the expectations with it instead of leaving a test that asserts yesterday's arithmetic.
  it("keeps the deadline chain in the order the answer depends on", () => {
    const scanBudget = resolveWindowedBudgetMs(60000, Date.now() + DEADLINE_MS);
    expect(scanBudget).toBe(400); // clamped floor: the scan's budget expires first, well before the deadline
    expect(SEARCH_WINDOWED_RESERVE_MS).toBe(SEARCH_SEND_RESERVE_MS + SEARCH_LADDER_FLOOR_MS);
    expect(DEADLINE_MS - SEARCH_SEND_RESERVE_MS).toBeGreaterThan(scanBudget); // the loop's deadline outlives the scan's
    expect(DEADLINE_MS - SEARCH_SEND_RESERVE_MS).toBeLessThan(DEADLINE_MS); // and stays inside the handler's race
    expect(DEFAULT_RESPONSE_DEADLINE_MS).toBeGreaterThanOrEqual(DEADLINE_MS); // a smaller test ceiling, not a bigger one
    // Why the ladder floor is exempt from the scan window's deadline: at the production ceiling the floor ends on exactly
    // the instant the scan windows stop (6,500 - 2,200 = 4,300 for the scan, then 1,500 of floor, then 700 to send), so
    // holding the floor to that deadline would put the two on one instant and the narrowed read could never finish.
    const productionCeiling = DEFAULT_RESPONSE_DEADLINE_MS;
    // One clock reading for both sides. resolveWindowedBudgetMs reads Date.now() by default, so computing the scan
    // budget here and then asserting an exact constant identity made this line depend on whether a millisecond ticked
    // between the two readings: 4300 became 4299 and the 5800 identity became 5799. That is not a ceiling problem and
    // not a busy runner - it is a test deriving a value from the clock and then asserting to the digit. The function
    // takes `now` for exactly this, so the identity is arithmetic again and no fake timers are involved.
    const productionNow = 1_767_000_000_000;
    const productionScan = resolveWindowedBudgetMs(8000, productionNow + productionCeiling, productionNow);
    expect(productionScan + SEARCH_LADDER_FLOOR_MS).toBe(productionCeiling - SEARCH_SEND_RESERVE_MS);
  });

  it("serves the rows it already accumulated, as a partial page that says the deadline cut it", async () => {
    // Window one answers with 101 raw rows (scanSize + 1, so there are more behind it) of which only three are in the
    // reader's city - the page is still short, so the loop asks for a second window, and that one takes 2,500ms to
    // settle, long past the loop's deadline at 1,300ms.
    // Answering empty here would turn "we have three rows and ran out of time" into "there is nothing here", which is
    // the lie this whole path exists to avoid.
    state.firstRows = WINDOW_LIMIT;
    state.inCity = 3;
    state.slowFromWindow = 2;
    const started = Date.now();
    const res = await GET(new Request(URL_SF));
    const elapsed = Date.now() - started;
    const body = await res.json();

    // It waited for its own deadline (not a short page, not the scan's 400ms budget) and answered before the outer
    // race at DEADLINE_MS could: with the two bounds on the same instant this request answered 503 with zero rows.
    expect(elapsed).toBeGreaterThanOrEqual(DEADLINE_MS - SEARCH_SEND_RESERVE_MS - 100);
    expect(elapsed).toBeLessThan(DEADLINE_MS);
    expect(res.status).toBe(200);
    expect(body.jobs.length).toBe(3);
    expect(body.partial).toBe(true);
    expect(body.partialReason).toBe("deadline");
    // The header names exactly what the body says: one expression feeds both.
    expect(res.headers.get("x-cm-partial")).toBe(body.partialReason);
    // The same fact in a header: monitors read headers, not bodies, and a partial 200 with a short list is
    // indistinguishable from a complete one there.
    expect(res.headers.get("x-cm-partial")).toBe("deadline");
    // A cut page: a real position to continue from, and no total it did not compute.
    expect(body.hasNextPage).toBe(true);
    expect(body.nextCursor).toBeTruthy();
    expect(body.totalCount).toBeNull();
    // It is the handler's answer, not the wrapper's backstop: that one carries x-cm-degraded and no rows.
    expect(res.headers.get("x-cm-degraded")).toBeNull();
    expect(res.headers.get("server-timing")).toContain("app");
    expect(res.headers.get("server-timing")).not.toContain("wrapper-deadline");
  }, 20000);

  it("says which bound fired when it has nothing to serve, instead of an empty page that looks fine", async () => {
    state.firstRows = 0;
    state.slowFromWindow = 1;
    const started = Date.now();
    const res = await GET(new Request(URL_SF));
    const elapsed = Date.now() - started;
    const body = await res.json();

    expect(elapsed).toBeGreaterThanOrEqual(DEADLINE_MS - SEARCH_SEND_RESERVE_MS - 100);
    expect(elapsed).toBeLessThan(DEADLINE_MS);
    expect(res.status).toBe(503);
    expect(res.headers.get("x-cm-degraded")).toBe("handler-deadline");
    expect(res.headers.get("server-timing")).toContain("handler-deadline");
    expect(body.degraded).toBe(true);
    expect(body.jobs).toEqual([]);
  }, 20000);

  it("carries no deadline field and no deadline header when the request never reaches the deadline", async () => {
    // The other half of the proof, and the one a deadline patch is most likely to break quietly: a request that answers
    // inside its ceiling has to look exactly like it did before the bound existed. The body shape is pinned by the route
    // suites; what this adds is the absence, which no other test asserts.
    state.firstRows = 24;
    state.inCity = 24;
    const res = await GET(new Request(URL_SF));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.jobs.length).toBe(24);
    expect(body.partial).toBeUndefined();
    expect(body.partialReason).toBeUndefined();
    expect(res.headers.get("x-cm-partial")).toBeNull();
    expect(res.headers.get("x-cm-degraded")).toBeNull();
    expect(res.headers.get("server-timing")).not.toContain("handler-deadline");
    expect(res.headers.get("server-timing")).not.toContain("wrapper-deadline");
  }, 20000);
});
