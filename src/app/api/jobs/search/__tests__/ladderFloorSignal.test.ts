// 18 Dec, keeper's finding on #2687: the ladder floor read could not run in production at all, and nothing in the suite
// noticed. searchBudgetSignal is one AbortSignal.timeout created at branch entry for the scan's budget, and the floor
// read only runs once budgetExpired() is true, so by then that signal has already fired. supabase-js hands the signal to
// fetch, and fetch rejects at once on an aborted signal, so the narrowed read errored before it started and the serve
// was dead. ladderFloorServe.test.ts could not see it because its mock ignores abortSignal.
//
// This file is the same branch with a mock that honours abortSignal the way fetch does: a query carrying an already
// aborted signal answers with an abort error instead of rows. That makes the serve's existence testable at all, and it
// makes the floor-versus-deadline collision testable for the first time - the floor ends on the same instant the scan
// windows stop at production numbers, so holding it to that deadline loses the rows it exists to fetch.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { SEARCH_LADDER_FLOOR_MS, SEARCH_SEND_RESERVE_MS } from "@/lib/api/responseDeadline";

const state = vi.hoisted(() => ({ calls: 0, narrowedRows: 0, narrowedDelayMs: 80, firstDelayMs: 1200, abortedReads: 0, abortedMidFlight: 0 }));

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
    const chain: { signal?: AbortSignal } = {};
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") return (res: any) => {
          if (!table.startsWith("jobs")) return Promise.resolve({ data: [], count: 0, error: null }).then(res);
          state.calls++;
          // What fetch does: a signal that has already fired rejects the read at once, before it costs anything. This
          // is the line the whole file turns on - a mock without it cannot tell a read that ran from a read that died.
          if (chain.signal?.aborted === true) {
            state.abortedReads++;
            return Promise.resolve({ data: null, count: null, error: { name: "AbortError", message: "The operation was aborted" } }).then(res);
          }
          if (state.calls === 1) {
            // The first window outlives the scan's budget and then hits the statement timeout with nothing in hand.
            return new Promise((resolve) => setTimeout(() => resolve({ data: null, count: null, error: statementTimeout }), state.firstDelayMs)).then(res);
          }
          // Everything after the first window is the ladder's narrowed read: with the budget spent, the count retry
          // above the ladder is skipped, so the next read this route issues is the floor's.
          const rows = Array.from({ length: state.narrowedRows }, (_, i) => row(i + 1));
          // A read in flight that is aborted stops where it is, the way fetch does. This is what makes "aborted, not
          // abandoned" testable: a detached read would resolve here later and nobody would know.
          return new Promise((resolve) => {
            const timer = setTimeout(() => resolve({ data: rows, count: rows.length, error: null }), state.narrowedDelayMs);
            chain.signal?.addEventListener("abort", () => {
              clearTimeout(timer);
              state.abortedMidFlight++;
              resolve({ data: null, count: null, error: { name: "AbortError", message: "The operation was aborted" } });
            }, { once: true });
          }).then(res);
        };
        if (prop === "maybeSingle" || prop === "single") return async () => ({ data: null, error: null });
        return (value?: unknown) => { if (prop === "abortSignal") chain.signal = value as AbortSignal; return b; };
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
const URL_NASHIK = "http://localhost/api/jobs/search?page=3&pageSize=25&location=Nashik&country_code=IN";

// 2,600 leaves 400ms of derived scan budget (the clamp), so the first window's 1,200ms read always outlives it, and
// leaves the 1,500ms floor and the 700ms send inside the deadline. The scan windows therefore stop at 2,600 - 700 =
// 1,900ms, which is the instant the floor's own 1,500ms can run past - the collision this file's second case is about.
const DEADLINE_MS = 2600;

beforeAll(async () => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    NEXT_PUBLIC_BILLING_ENABLED: "true",
    __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
    SEARCH_QUERY_BUDGET_MS: "60000",
    JOBS_SEARCH_RESPONSE_DEADLINE_MS: String(DEADLINE_MS),
  });
  GET = (await import("@/app/api/jobs/search/route")).GET;
}, 30000);

beforeEach(() => {
  state.calls = 0;
  state.narrowedRows = 0;
  state.narrowedDelayMs = 80;
  state.firstDelayMs = 1200;
  state.abortedReads = 0;
  state.abortedMidFlight = 0;
});
afterAll(() => {
  delete process.env.JOBS_SEARCH_RESPONSE_DEADLINE_MS;
  delete process.env.SEARCH_QUERY_BUDGET_MS;
});

describe("the floor read runs at all", () => {
  it("serves the narrowed window's rows, so a read carrying the scan's spent signal is not the last word", async () => {
    state.narrowedRows = 25;
    const res = await GET(new Request(URL_NASHIK));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.jobs.length).toBe(25);
    expect(body.partial).toBe(true);
    expect(body.partialReason).toBe("budget");
    expect(body.windowed).toBe(true);
    expect(res.headers.get("x-cm-windowed")).toBe("30");
    // Nothing on this request was answered by a read that died on an aborted signal.
    expect(state.abortedReads).toBe(0);
  }, 20000);

  it("stays the honest 503 when the narrowed window has nothing either", async () => {
    state.narrowedRows = 0;
    const res = await GET(new Request(URL_NASHIK));
    const body = await res.json();
    expect(res.status).toBe(503);
    expect(res.headers.get("x-cm-degraded")).toBe("query-timeout");
    expect(body.degraded).toBe(true);
    expect(body.jobs).toEqual([]);
    // The floor ran and came back empty, rather than never having run: no read was refused for an aborted signal.
    expect(state.abortedReads).toBe(0);
  }, 20000);
});

describe("a read that loses the race is aborted, not left running", () => {
  it("aborts the narrowed read when the handler's deadline answers first", async () => {
    // The floor starts at about 1,250ms and its own bound is 1,500ms, so it would run to about 2,750ms. The request
    // deadline at 2,600ms answers first, and the read behind that answer has to stop: a detached read keeps the isolate
    // working and the reader waits for the flush (measured on the #2687 build: answered at 6,500ms, received at 9.3s).
    state.narrowedRows = 25;
    state.narrowedDelayMs = 3000;
    const started = Date.now();
    const res = await GET(new Request(URL_NASHIK));
    const elapsed = Date.now() - started;

    expect(res.status).toBe(503);
    expect(res.headers.get("x-cm-degraded")).toBe("handler-deadline");
    // The answer did not wait for the 3,000ms read, and the read was cancelled rather than abandoned.
    //
    // That used to be asserted as `elapsed < 3000` as well, which was the same fact stated in wall-clock time - and the
    // only part of this case that a loaded machine could fail. The counter below proves it without a clock: a read the
    // answer waited for resolves instead of aborting, so `abortedMidFlight` would be 0, not 1. Removed rather than
    // widened, because a widened bound only moves the day it goes red.
    expect(state.abortedMidFlight).toBe(1);
  }, 20000);
});

describe("the floor is not held to the scan windows' deadline", () => {
  it("serves a narrowed read that answers after the windows' deadline but inside the floor", async () => {
    // The ladder starts at about 1,250ms (first window 1,200ms plus the 50ms count retry) and the scan windows' deadline
    // is 1,900ms, so a 1,200ms narrowed read answers at about 2,450ms: past that deadline, inside its own 1,500ms floor,
    // and inside the 2,600ms request deadline. Holding the floor to the windows' deadline would answer 503 at 1,900ms
    // with the rows already fetched.
    state.narrowedRows = 25;
    state.narrowedDelayMs = 1200;
    const started = Date.now();
    const res = await GET(new Request(URL_NASHIK));
    const elapsed = Date.now() - started;
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.jobs.length).toBe(25);
    expect(body.partialReason).toBe("budget");
    expect(elapsed).toBeGreaterThan(DEADLINE_MS - SEARCH_SEND_RESERVE_MS);
    expect(elapsed).toBeLessThan(DEADLINE_MS);
    expect(res.headers.get("x-cm-degraded")).toBeNull();
    // The floor still bounds the read: a narrowed query is not allowed to run past SEARCH_LADDER_FLOOR_MS.
    expect(SEARCH_LADDER_FLOOR_MS).toBeGreaterThan(1200);
  }, 20000);
});
