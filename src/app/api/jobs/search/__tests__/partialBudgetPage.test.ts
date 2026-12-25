// 17 Dec: a sparse city's page 3 answered 503 with an empty array because the windowed scan ran out of budget after
// it had already found rows. Measured on build 0d65e1fd101a: Nashik pages 1-2 at 200 in 1.0s and 0.5s, page 3 at 503
// in 6.6s, because the window that crosses out of the dated rows costs seconds. The reader was told there was nothing
// more when there was. These tests pin the two halves of the honest answer: rows in hand come back as a short page with
// a cursor and no total, and no rows in hand is still the 503.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  SEARCH_DEFAULT_RESPONSE_DEADLINE_MS,
  SEARCH_DEADLINE_ENV,
  SEARCH_LADDER_FLOOR_MS,
  SEARCH_POST_BUDGET_RESERVE_MS,
  SEARCH_SEND_RESERVE_MS,
  SEARCH_WINDOWED_MIN_BUDGET_MS,
  SEARCH_WINDOWED_RESERVE_MS,
  resolveWindowedBudgetMs,
} from "@/lib/api/responseDeadline";

const state = vi.hoisted(() => ({ rows: [] as any[], delayMs: 0, grow: false, reads: 0 }));

vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));
vi.mock("@supabase/supabase-js", () => {
  function from(table: string) {
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") return (res: any) => {
          // Each read answers NEW ids while state.grow is set. The scan now stops when a window adds nothing new (a
          // no-progress handover, 20 Dec), so a fixture that answered the same ids every window would end the scan
          // before its budget could expire - which is the state these cells are about.
          const rows = table.startsWith("jobs")
            ? state.rows.map((r, i) => ({ ...r, ...(state.grow ? { id: `${r.id}-${state.reads}-${i}` } : {}) }))
            : [];
          state.reads += 1;
          const settle = () => Promise.resolve({ data: rows, count: null, error: null }).then(res);
          return state.delayMs > 0 ? new Promise((r) => setTimeout(r, state.delayMs)).then(settle) : settle();
        };
        if (prop === "maybeSingle" || prop === "single") return async () => ({ data: null, error: null });
        return () => b;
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
const previousBudget = process.env.SEARCH_QUERY_BUDGET_MS;
const previousDeadline = process.env[SEARCH_DEADLINE_ENV];

const row = (id: string, location: string) => ({
  id,
  title: "Mechanical Engineer",
  company: "Verified Employer",
  location,
  posted_at: "2026-12-16T10:00:00+00:00",
  created_at: "2026-12-16T10:00:00+00:00",
  first_seen_at: "2026-12-16T10:00:00+00:00",
  is_active: true,
  status: "active",
  source: "greenhouse",
  source_type: "ats",
  country_code: "IN",
  category: "engineering",
  job_type: "full-time",
  remote: false,
  verified: true,
  description: "",
});

beforeAll(async () => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    NEXT_PUBLIC_BILLING_ENABLED: "true",
    __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
    // Small on purpose: two windows of 300ms against a 400ms budget run out with rows already in hand.
    SEARCH_QUERY_BUDGET_MS: "400",
    [SEARCH_DEADLINE_ENV]: "6000",
  });
  GET = (await import("@/app/api/jobs/search/route")).GET;
}, 30000);

beforeEach(() => {
  state.rows = [];
  state.delayMs = 0;
  state.grow = false;
  state.reads = 0;
});

describe("a windowed search cut short by its budget", () => {
  it("answers the rows it already has as a short page, with a cursor and no total", async () => {
    // A full window (more raw rows than the 100-row scan) with two that survive the location match, so the loop has
    // to ask for a second window - which is the one the budget refuses.
    state.rows = [
      row("j1", "Nashik, Maharashtra, India"),
      row("j2", "Nashik, Maharashtra, India"),
      ...Array.from({ length: 99 }, (_, i) => row(`m${i}`, "Mansfield, Massachusetts")),
    ];
    state.delayMs = 300;
    state.grow = true;
    const res = await GET(new Request("http://localhost/api/jobs/search?page=1&pageSize=25&location=Nashik"));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.degraded).toBeUndefined();
    expect(body.jobs.length).toBeGreaterThan(0);
    // A cut page always has more behind it, and the cursor is a real position in the same order.
    expect(body.hasNextPage).toBe(true);
    expect(typeof body.nextCursor).toBe("string");
    expect(body.nextCursor.length).toBeGreaterThan(0);
    // It must never claim a total it did not compute, and it must be tellable from a complete page.
    expect(body.totalCount).toBeNull();
    expect(body.partial).toBe(true);
    expect(body.partialReason).toBe("budget");
    // And the header names exactly what the body says: one expression feeds both, so a drift is a test failure.
    expect(res.headers.get("x-cm-partial")).toBe(body.partialReason);
    // And the same fact in a header, because a monitor reads headers, not bodies: a partial 200 with a short list is
    // indistinguishable from a complete one there, which is why every degraded answer we caught was one a header named.
    expect(res.headers.get("x-cm-partial")).toBe("budget");
  }, 20000);

  it("says nothing in the partial header on a complete page", async () => {
    // The negative half: if the header were unconditional it would say "partial" on every read and be worth nothing.
    state.rows = [row("j1", "Nashik, Maharashtra, India"), row("j2", "Nashik, Maharashtra, India")];
    const res = await GET(new Request("http://localhost/api/jobs/search?page=1&pageSize=25&location=Nashik"));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.partial).toBeUndefined();
    expect(res.headers.get("x-cm-partial")).toBeNull();
  }, 20000);

  it("answers no total on a cut page with the counted feed switched off", async () => {
    // FEED_NO_COUNT defaults on, which is why the first case can pass without this one: with the flag on, totalCount is
    // null for a reason that has nothing to do with the cut. With it off the initial value is 0, so this case is what
    // proves the null comes from the budget cut itself. It fails if the assignment inside the budgetCutPage block goes.
    const feedNoCount = await import("@/lib/jobs/feedNoCount");
    feedNoCount.__setFeedNoCountForTests(false);
    try {
      state.rows = [
        row("j1", "Nashik, Maharashtra, India"),
        row("j2", "Nashik, Maharashtra, India"),
        ...Array.from({ length: 99 }, (_, i) => row(`m${i}`, "Mansfield, Massachusetts")),
      ];
      state.delayMs = 300;
    state.grow = true;
      const res = await GET(new Request("http://localhost/api/jobs/search?page=1&pageSize=25&location=Nashik"));
      const body = await res.json();
      expect(res.status).toBe(200);
      expect(body.jobs.length).toBeGreaterThan(0);
      expect(body.partial).toBe(true);
      expect(body.totalCount).toBeNull();
    } finally {
      feedNoCount.__setFeedNoCountForTests(null);
    }
  }, 20000);

  it("stays the honest 503 when the budget expires before any row survived the filter", async () => {
    // The pool's substring prefilter returns rows from other places; none of them admits Nashik, so nothing accumulates
    // and the budget runs out with an empty hand.
    state.rows = Array.from({ length: 101 }, (_, i) => row(`m${i}`, "Mansfield, Massachusetts"));
    state.delayMs = 300;
    state.grow = true;
    const res = await GET(new Request("http://localhost/api/jobs/search?page=1&pageSize=25&location=Nashik"));
    expect(res.status).toBe(503);
    expect(res.headers.get("x-cm-degraded")).toBe("query-timeout");
    // The budget ran out with nothing in hand, so the ladder never ran: no x-cm-ladder. That absence is the other
    // half of the distinction, and it is what makes the header worth having.
    expect(res.headers.get("x-cm-ladder")).toBeNull();
    const body = await res.json();
    expect(body.degraded).toBe(true);
    expect(body.jobs).toEqual([]);
    expect(body.hasNextPage).toBe(false);
    expect(body.nextCursor).toBeNull();
  }, 20000);

  it("stops before the request deadline, because its own query budget sits above it", async () => {
    // The production shape, and the reason the first cut of this fix never fired: SEARCH_QUERY_BUDGET_MS is 8000 and the
    // request deadline is 6500, so a scan that ran to its own budget was answered by the wrapper first - 503 at 6.6s on
    // the live build, with the rows it had found thrown away. The branch now derives its budget from the deadline.
    const prevBudget = process.env.SEARCH_QUERY_BUDGET_MS;
    const prevDeadline = process.env[SEARCH_DEADLINE_ENV];
    process.env.SEARCH_QUERY_BUDGET_MS = "30000";
    process.env[SEARCH_DEADLINE_ENV] = "1600";
    try {
      state.rows = [
        row("j1", "Nashik, Maharashtra, India"),
        row("j2", "Nashik, Maharashtra, India"),
        ...Array.from({ length: 99 }, (_, i) => row(`m${i}`, "Mansfield, Massachusetts")),
      ];
      state.delayMs = 300;
    state.grow = true;
      const started = Date.now();
      const res = await GET(new Request("http://localhost/api/jobs/search?page=1&pageSize=25&location=Nashik"));
      const elapsed = Date.now() - started;
      const body = await res.json();
      // Answered by the branch, inside the deadline, rather than by the wrapper's empty 503.
      expect(res.status).toBe(200);
      expect(body.partial).toBe(true);
      expect(body.jobs.length).toBeGreaterThan(0);
      expect(elapsed).toBeLessThan(1600);
      // The derived budget is what fires here, not the handler deadline - the deadline's own cut is covered in
      // handlerDeadline.test.ts - so the header names the budget.
      expect(res.headers.get("x-cm-partial")).toBe("budget");
    } finally {
      process.env.SEARCH_QUERY_BUDGET_MS = prevBudget;
      process.env[SEARCH_DEADLINE_ENV] = prevDeadline;
    }
  }, 20000);
});

describe("the windowed reserve covers the ladder floor and the send, as two named parts", () => {
  it("holds back the floor as well as the send, and never drops below the sane minimum", () => {
    // Pin the relationship, not the numbers: the ladder floor will be tuned and the send cost will not, so a change to
    // either has to move the reserve with it or fail here rather than in production, where rows are found and thrown
    // away. The floor is query time needed AFTER the budget expires; the send is what it costs to format and answer.
    expect(SEARCH_POST_BUDGET_RESERVE_MS).toBeGreaterThanOrEqual(SEARCH_LADDER_FLOOR_MS);
    expect(SEARCH_WINDOWED_RESERVE_MS).toBe(SEARCH_SEND_RESERVE_MS + SEARCH_POST_BUDGET_RESERVE_MS);
    expect(SEARCH_WINDOWED_RESERVE_MS).toBeGreaterThanOrEqual(SEARCH_LADDER_FLOOR_MS + SEARCH_SEND_RESERVE_MS);

    // The production shape: configured 8000 against the search route's own 9000 deadline expires the scan at 5.9s,
    // leaving the floor 2.4s and the send 0.7s inside the deadline. This reads SEARCH_DEFAULT_RESPONSE_DEADLINE_MS and
    // not the shared constant: the two are separate numbers so either route can move on its own evidence (25 Dec, when
    // the recommended feed's default went 6500 -> 9000 and this one did not move).
    const now = 1_000_000;
    const budget = resolveWindowedBudgetMs(8000, now + SEARCH_DEFAULT_RESPONSE_DEADLINE_MS, now);
    expect(budget).toBe(SEARCH_DEFAULT_RESPONSE_DEADLINE_MS - SEARCH_WINDOWED_RESERVE_MS);
    expect(budget).toBe(5900);
    expect(budget).toBeGreaterThanOrEqual(2000);

    // A nearly-expired request keeps the floor rather than a negative budget, and a configured budget under the derived
    // one still wins; a caller with no deadline is untouched.
    expect(resolveWindowedBudgetMs(8000, now + 300, now)).toBe(SEARCH_WINDOWED_MIN_BUDGET_MS);
    expect(resolveWindowedBudgetMs(2500, now + SEARCH_DEFAULT_RESPONSE_DEADLINE_MS, now)).toBe(2500);
    expect(resolveWindowedBudgetMs(8000, undefined, now)).toBe(8000);
  });
});

afterAll(() => {
  if (previousBudget === undefined) delete process.env.SEARCH_QUERY_BUDGET_MS;
  else process.env.SEARCH_QUERY_BUDGET_MS = previousBudget;
  if (previousDeadline === undefined) delete process.env[SEARCH_DEADLINE_ENV];
  else process.env[SEARCH_DEADLINE_ENV] = previousDeadline;
});
