// 17 Dec: a sparse city's page 3 answered 503 with an empty array because the windowed scan ran out of budget after
// it had already found rows. Measured on build 0d65e1fd101a: Nashik pages 1-2 at 200 in 1.0s and 0.5s, page 3 at 503
// in 6.6s, because the window that crosses out of the dated rows costs seconds. The reader was told there was nothing
// more when there was. These tests pin the two halves of the honest answer: rows in hand come back as a short page with
// a cursor and no total, and no rows in hand is still the 503.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { SEARCH_DEADLINE_ENV } from "@/lib/api/responseDeadline";

const state = vi.hoisted(() => ({ rows: [] as any[], delayMs: 0 }));

vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));
vi.mock("@supabase/supabase-js", () => {
  function from(table: string) {
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") return (res: any) => {
          const rows = table.startsWith("jobs") ? state.rows.map((r) => ({ ...r })) : [];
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
    const res = await GET(new Request("http://localhost/api/jobs/search?page=1&pageSize=25&location=Nashik"));
    expect(res.status).toBe(503);
    expect(res.headers.get("x-cm-degraded")).toBe("query-timeout");
    const body = await res.json();
    expect(body.degraded).toBe(true);
    expect(body.jobs).toEqual([]);
    expect(body.hasNextPage).toBe(false);
    expect(body.nextCursor).toBeNull();
  }, 20000);
});

afterAll(() => {
  if (previousBudget === undefined) delete process.env.SEARCH_QUERY_BUDGET_MS;
  else process.env.SEARCH_QUERY_BUDGET_MS = previousBudget;
  if (previousDeadline === undefined) delete process.env[SEARCH_DEADLINE_ENV];
  else process.env[SEARCH_DEADLINE_ENV] = previousDeadline;
});
