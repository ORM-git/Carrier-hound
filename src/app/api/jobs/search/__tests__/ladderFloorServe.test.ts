// 18 Dec: page 3 of a guest cursor walk on Nashik answered 503 at 6,620ms with zero rows and no cursor, on a build
// that carried the partial-page fix (build b8cf46838c09, request 7918ca57). That page is a first window that hits the
// statement timeout with nothing accumulated, and the narrowed posted_at ladder was the only read that could still
// answer it - but it gave up the moment the search budget was spent. These tests pin the two halves: the narrowed
// window's rows are served as a partial page, and a narrowed window that returns nothing stays the honest 503.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_RESPONSE_DEADLINE_MS,
  SEARCH_LADDER_FLOOR_MS,
  SEARCH_SEND_RESERVE_MS,
  SEARCH_WINDOWED_MIN_BUDGET_MS,
  SEARCH_WINDOWED_RESERVE_MS,
  resolveWindowedBudgetMs,
} from "@/lib/api/responseDeadline";

const state = vi.hoisted(() => ({ calls: 0, narrowedRows: 0, narrowedDelayMs: 80, firstDelayMs: 1200, firstError: "statement" as "statement" | "budget", narrowedError: null as any }));

vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));
vi.mock("@supabase/supabase-js", () => {
  const row = (i: number) => ({
    id: `row-${i}`,
    title: `Engineer ${i}`,
    company: "Acme",
    company_id: null,
    location: "Nashik, Maharashtra",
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
  const statementTimeout = { code: "57014", message: "canceling statement due to statement timeout" };
  function from(table: string) {
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") return (res: any) => {
          if (!table.startsWith("jobs")) return Promise.resolve({ data: [], count: 0, error: null }).then(res);
          state.calls++;
          // The first window runs past the search budget and then hits the statement timeout with nothing in hand.
          // The narrowed posted_at window is the next read, and what it returns is the variable under test.
          if (state.calls === 1) {
            // The first window spends the budget and then answers with an error. Which error is the variable: a
            // statement timeout (57014) is the case this file was written for, and a budget abort is the case a
            // reader actually hit at 4.3s on 18 Dec - the route's own AbortSignal, not Postgres.
            const err = state.firstError === "statement" ? statementTimeout : { name: "AbortError", message: "The operation was aborted", code: "ABORT_ERR" };
            return new Promise((resolve) => setTimeout(() => resolve({ data: null, count: null, error: err }), state.firstDelayMs)).then(res);
          }
          // Call two is the ladder's narrowed read, not the estimated-count retry: that retry re-runs the same scan for
          // a count a cut page never reports, so the route now skips it once the scan's budget is spent (18 Dec), which
          // is the case this fixture sets up. The first window's 57014 is what puts the request on the ladder.
          const rows = Array.from({ length: state.narrowedRows }, (_, i) => row(i + 1));
          // The narrowed read can also come back with an error beside its rows, which is the third outcome of the
          // ladder: neither served nor a floor expiry, and the route must not treat it as rows in hand.
          return new Promise((resolve) => setTimeout(() => resolve({ data: state.narrowedError ? null : rows, count: state.narrowedError ? null : rows.length, error: state.narrowedError }), state.narrowedDelayMs)).then(res);
        };
        if (prop === "maybeSingle" || prop === "single") return async () => ({ data: null, error: null });
        return () => b;
      },
    });
    return b;
  }
  const client = {
    // A bearer is a reader here, exactly as the route reads it: `auth.getUser(token)` answers a user for THE test
    // token and null for everything else - including any other string, so a future cell that sends a token expecting
    // guest semantics cannot be silently authenticated.
    auth: {
      getUser: async (t?: string) => (t === "tok-in"
        ? { data: { user: { id: "u_in", email: "in@example.com" } }, error: null }
        : { data: { user: null }, error: { message: "invalid" } }),
    },
    from,
    rpc: async () => ({ data: { allowed: true, retry_after: 0, current_count: 1 }, error: null }),
  };
  return { createClient: () => client };
});

let GET: (r: Request) => Promise<Response>;
const URL_NASHIK = "http://localhost/api/jobs/search?page=3&pageSize=25&location=Nashik&country_code=IN";
// The two floor cases below read the timing trace, which this route serves only to a reader whose request carries a
// session (the debug header is gated on one). They are signed in for that reason; the guest path keeps its own case.
const SIGNED_IN = { Authorization: "Bearer tok-in" };

/**
 * Track the floor's own timer while a request runs: which handle it armed, whether that handle was cleared, and
 * whether anything armed with the floor's delay is still pending afterwards. The route is allowed to arm other
 * timers (the mock's query delays), so this looks only at the delay the floor uses.
 */
async function withFloorTimerTracking<T>(run: () => Promise<T>) {
  const realSetTimeout = globalThis.setTimeout;
  const realClearTimeout = globalThis.clearTimeout;
  const armed = new Map<any, number>();
  const cleared: any[] = [];
  let floorHandle: any = undefined;
  const setSpy = vi.spyOn(globalThis, "setTimeout").mockImplementation(((fn: any, ms?: number, ...rest: any[]) => {
    const handle = realSetTimeout(fn as any, ms as any, ...rest);
    armed.set(handle, ms ?? 0);
    if (ms === SEARCH_LADDER_FLOOR_MS) floorHandle = handle;
    return handle;
  }) as any);
  const clearSpy = vi.spyOn(globalThis, "clearTimeout").mockImplementation(((handle: any) => {
    cleared.push(handle);
    armed.delete(handle);
    return realClearTimeout(handle);
  }) as any);
  try {
    const result = await run();
    return {
      result,
      floorHandle,
      floorCleared: floorHandle !== undefined && cleared.includes(floorHandle),
      floorTimersLeftArmed: [...armed.values()].filter((ms) => ms === SEARCH_LADDER_FLOOR_MS).length,
    };
  } finally {
    setSpy.mockRestore();
    clearSpy.mockRestore();
  }
}

beforeAll(async () => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    NEXT_PUBLIC_BILLING_ENABLED: "true",
    __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
    // "Budget spent" is driven by the deadline now, not by a pinned budget: the route derives the windowed budget as
    // min(configured, deadline - now - SEARCH_WINDOWED_RESERVE_MS). A configured budget far above the deadline's slice
    // means the derived value is what expires, so the test never restates the number the budget change replaced.
    // Derived from the constants rather than restated (22 Dec): the floor is a tuned number and this fixture kept its old
    // value in a literal, so the floor move to 2,400 put the floor outside a 2,600 deadline and the floor case below
    // answered the handler deadline instead. Reserve plus the clamp budget is the shape where the floor and the send
    // both fit inside the deadline by construction: 3,100 + 400 = 3,500 = 400 budget + 2,400 floor + 700 send.
    SEARCH_QUERY_BUDGET_MS: "60000",
    JOBS_SEARCH_RESPONSE_DEADLINE_MS: String(SEARCH_WINDOWED_RESERVE_MS + SEARCH_WINDOWED_MIN_BUDGET_MS),
  });
  GET = (await import("@/app/api/jobs/search/route")).GET;
}, 30000);

beforeEach(() => {
  state.calls = 0;
  state.narrowedRows = 0;
  state.narrowedDelayMs = 80;
  state.narrowedError = null;
  state.firstError = "statement";
  state.firstDelayMs = 1200;
});
afterAll(() => {
  delete process.env.JOBS_SEARCH_RESPONSE_DEADLINE_MS;
  delete process.env.SEARCH_QUERY_BUDGET_MS;
});

describe("a first window that times out with nothing in hand still gets one narrowed read", () => {
  it("serves the narrowed window's rows as a partial page with its window, not an empty 503", async () => {
    state.narrowedRows = 25;
    const tracked = await withFloorTimerTracking(() => GET(new Request(URL_NASHIK)));
    const res = tracked.result;
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.jobs.length).toBe(25);
    // It says what it is: a page from a narrower time slice, not the whole feed.
    expect(body.partial).toBe(true);
    expect(body.partialReason).toBe("budget");
    // The success side of the same branch is already named by the partial header; the ladder header belongs to the 503.
    expect(res.headers.get("x-cm-ladder")).toBeNull();
    expect(body.windowed).toBe(true);
    expect(body.windowDays).toBe(30);
    expect(res.headers.get("x-cm-windowed")).toBe("30");
    expect(body.nextCursor).toBeTruthy();
    expect(body.totalCount).toBeNull();
    // Not the deadline's answer, and not the degraded card's.
    expect(res.headers.get("x-cm-degraded")).toBeNull();
    expect(body.degraded).toBeUndefined();
    // The floor's timer is released on the success path too, which is the path that was leaking: the narrowed read
    // answered, so nothing may stay armed for the rest of the floor holding this scope open.
    expect(tracked.floorHandle).toBeDefined();
    expect(tracked.floorCleared).toBe(true);
    expect(tracked.floorTimersLeftArmed).toBe(0);
  }, 20000);

  it("stays the honest 503 when the narrowed window has nothing either", async () => {
    // A short page with no rows on it reads as "no jobs", which is worse than saying the search could not be answered.
    state.narrowedRows = 0;
    // Signed in: the timing trace is for the reader whose session earns it, and what this case is about is the ladder's
    // floor, not the guest path. The guest path is pinned in its own case below.
    const res = await GET(new Request(URL_NASHIK, { headers: { ...SIGNED_IN, "x-cm-debug-timing": "1" } }));
    expect(res.status).toBe(503);
    expect(res.headers.get("x-cm-degraded")).toBe("query-timeout");
    // The branch says so, in a header and in the debug trace: without these, "the ladder ran and found nothing" and
    // "the ladder never ran" are the same 503 to a reader and to every monitor.
    expect(res.headers.get("x-cm-ladder")).toBe("empty");
    expect(res.headers.get("x-cm-timing")).toContain("ladder_attempt");
    expect(res.headers.get("x-cm-timing")).toContain("ladder_empty");
    const body = await res.json();
    expect(body.degraded).toBe(true);
    expect(body.jobs).toEqual([]);
  }, 20000);
  it("stays the honest 503 when the narrowed read itself errors, rather than serving what it returned", async () => {
    // The ladder has three outcomes and this is the third: the narrowed read comes back with an error. It is neither
    // rows in hand nor a floor expiry, and the route must fall to the same 503 as an empty narrowed read - a page
    // built from a failed read is the "no jobs" lie with extra steps. The keeper found this path unbound.
    // The keeper's fixture, verbatim: a first window cut by the budget at 1.8s, and a narrowed read that comes back
    // with an error and no rows.
    // The deadline has to be long enough that the budget is DERIVED rather than clamped (4,000 - 2,200 = 1,800),
    // which is the condition that earns the ladder at all; it is restored below so the floor case after this one
    // keeps the production 2,600.
    const previousDeadline = process.env.JOBS_SEARCH_RESPONSE_DEADLINE_MS;
    process.env.JOBS_SEARCH_RESPONSE_DEADLINE_MS = "4000";
    state.firstError = "budget";
    state.firstDelayMs = 1800;
    state.narrowedRows = 0;
    state.narrowedError = { code: "57014", message: "canceling statement due to statement timeout" };
    const res = await GET(new Request(URL_NASHIK));
    if (previousDeadline === undefined) delete process.env.JOBS_SEARCH_RESPONSE_DEADLINE_MS;
    else process.env.JOBS_SEARCH_RESPONSE_DEADLINE_MS = previousDeadline;
    expect(res.status).toBe(503);
    expect(res.headers.get("x-cm-degraded")).toBe("query-timeout");
    expect(res.headers.get("x-cm-ladder")).toBe("error");
    const body = await res.json();
    expect(body.jobs).toEqual([]);
    expect(body.partial).toBeUndefined();
  }, 20000);

  it("an anonymous caller gets the same honest 503 and no timing trace", async () => {
    // The timing header is gated on a session, so the guest path keeps its own coverage: the 503, the ladder outcome and
    // the degraded name still reach an anonymous caller. Only the trace does not, because a stranger gets no internal
    // timings.
    state.narrowedRows = 0;
    const res = await GET(new Request(URL_NASHIK, { headers: { "x-cm-debug-timing": "1" } }));
    expect(res.status).toBe(503);
    expect(res.headers.get("x-cm-degraded")).toBe("query-timeout");
    expect(res.headers.get("x-cm-ladder")).toBe("empty");
    expect(res.headers.get("x-cm-timing")).toBeNull();
    const body = await res.json();
    expect(body.jobs).toEqual([]);
    expect(body.degraded).toBe(true);
  }, 20000);

  it("gives up at the floor when the narrowed read runs past it, instead of serving it late", async () => {
    // The floor is a bound, not a wish: a narrowed read slower than the floor must not hold the response past the
    // deadline. The first window is quick (just past the clamped 400ms budget, so the ladder starts straight away) and
    // the narrowed read is set past the floor, so the floor is what answers - not the read, and not the wrapper.
    state.narrowedRows = 25;
    state.narrowedDelayMs = SEARCH_LADDER_FLOOR_MS + 500;
    state.firstDelayMs = SEARCH_WINDOWED_MIN_BUDGET_MS + 50;
    const started = Date.now();
    const tracked = await withFloorTimerTracking(() => GET(new Request(URL_NASHIK, { headers: { ...SIGNED_IN, "x-cm-debug-timing": "1" } })));
    const res = tracked.result;
    const elapsed = Date.now() - started;

    expect(res.status).toBe(503);
    expect(res.headers.get("x-cm-degraded")).toBe("query-timeout");
    // A floor that expires is its own outcome, not "empty": the read was abandoned mid-statement, so nothing was
    // learned about what it would have returned. Folding it into "empty" is the lie that makes a ladder which is
    // routinely too slow look like a ladder that found nothing.
    expect(res.headers.get("x-cm-ladder")).toBe("timeout");
    expect(res.headers.get("x-cm-timing")).toContain("ladder_timeout");
    // It waited the floor, and answered at it rather than when the slow read finally came back.
    expect(elapsed).toBeGreaterThan(SEARCH_LADDER_FLOOR_MS - 200);
    expect(elapsed).toBeLessThan(SEARCH_LADDER_FLOOR_MS + SEARCH_WINDOWED_MIN_BUDGET_MS + 500);
    // The floor's timer fired and is still released: no handle left armed after the answer went out.
    expect(tracked.floorHandle).toBeDefined();
    expect(tracked.floorCleared).toBe(true);
    expect(tracked.floorTimersLeftArmed).toBe(0);
  }, 20000);
});

describe("the floor fits inside the reserve the windowed budget holds back", () => {
  it("expires the budget with room for the floor and the send, and fails loudly if the floor outgrows the reserve", () => {
    // Production numbers: a configured budget above the deadline, so the deadline-derived budget is what applies.
    const now = 1_000_000;
    const budget = resolveWindowedBudgetMs(8000, now + DEFAULT_RESPONSE_DEADLINE_MS, now);

    // The budget expires exactly one reserve before the deadline...
    expect(budget).toBe(DEFAULT_RESPONSE_DEADLINE_MS - SEARCH_WINDOWED_RESERVE_MS);
    expect(DEFAULT_RESPONSE_DEADLINE_MS - budget).toBe(SEARCH_WINDOWED_RESERVE_MS);
    // ...and that reserve pays for the floor first and the send after it, in that order.
    expect(SEARCH_WINDOWED_RESERVE_MS - SEARCH_LADDER_FLOOR_MS).toBeGreaterThanOrEqual(SEARCH_SEND_RESERVE_MS);
    // If the floor ever grows past what is held back, this fails here instead of throwing the rows away at 6.6s.
    expect(SEARCH_LADDER_FLOOR_MS + SEARCH_SEND_RESERVE_MS).toBeLessThanOrEqual(SEARCH_WINDOWED_RESERVE_MS);
  });
});

describe("a first window cut by this route's own budget", () => {
  afterEach(() => { process.env.JOBS_SEARCH_RESPONSE_DEADLINE_MS = "2600"; });
  it("enters the ladder and serves the narrowed window's rows instead of the empty 503", async () => {
    // 18 Dec, live: the reader's first window was cut by our AbortSignal at 4,300ms - the trace reads issued at 246,
    // resolved 4055, total 4301, i.e. the budget expiry to the millisecond - and the answer was a 503 with an empty
    // list while 1,500ms of the request's own budget sat reserved for a ladder read the route refused to attempt on a
    // first window. This is that read, now attempted.
    // A deadline long enough that the budget is derived rather than clamped (4,000 - 2,200 = 1,800), which is the
    // condition that earns the ladder: the reserve was actually held back. A real abort rejects at the budget instant,
    // so the first read settles at 1,800 with the full reserve still ahead of it.
    process.env.JOBS_SEARCH_RESPONSE_DEADLINE_MS = "4000";
    state.firstError = "budget";
    state.firstDelayMs = 1800;
    state.narrowedRows = 25;
    const res = await GET(new Request(URL_NASHIK));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.jobs.length).toBe(25);
    expect(body.partial).toBe(true);
    expect(body.nextCursor).toBeTruthy();
    expect(res.headers.get("x-cm-degraded")).toBeNull();
    expect(body.degraded).toBeUndefined();
  }, 20000);

  it("still answers the honest 503 when the narrowed read comes back empty", async () => {
    process.env.JOBS_SEARCH_RESPONSE_DEADLINE_MS = "4000";
    state.firstError = "budget";
    state.firstDelayMs = 1800;
    state.narrowedRows = 0;
    const res = await GET(new Request(URL_NASHIK));
    const body = await res.json();
    expect(res.status).toBe(503);
    expect(res.headers.get("x-cm-degraded")).toBe("query-timeout");
    expect(body.jobs).toEqual([]);
  }, 20000);
});
