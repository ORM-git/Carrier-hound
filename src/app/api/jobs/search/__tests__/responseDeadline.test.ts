// 17 Dec: the page's own feed request had no wall-clock deadline. Measured on build 0c0f80fb9524, a first load ran
// 36,951ms and the platform answered 502 - a failure the client reads as a network error, with no card and no notice.
// The recommended feed has been wrapped in one deadline since 10-11 Dec; search never was. Its per-stage budgets add
// up, and the awaits above the query budget (auth.getUser, entitlement, preferences, resume) have no budget at all.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_RESPONSE_DEADLINE_MS, SEARCH_DEADLINE_ENV } from "@/lib/api/responseDeadline";

const state = vi.hoisted(() => ({ hang: false }));

vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));
vi.mock("@supabase/supabase-js", () => {
  function from(table: string) {
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") return (res: any) => {
          // A jobs scan that never settles: the shape that produced the 37-second request.
          if (table.startsWith("jobs") && state.hang) return new Promise(() => {});
          return Promise.resolve({ data: [], count: 0, error: null }).then(res);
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

const previousDeadline = process.env[SEARCH_DEADLINE_ENV];

beforeAll(async () => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    NEXT_PUBLIC_BILLING_ENABLED: "true",
    __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
    // The query budget is pushed out of the way on purpose: the deadline is the only thing that can answer these.
    SEARCH_QUERY_BUDGET_MS: "30000",
    [SEARCH_DEADLINE_ENV]: "600",
  });
  // GET only: the ceiling is proven through the route, not through a helper the route happens to export. A route
  // module may not export anything but Next's own entry points (17 Dec: an extra export broke the build).
  GET = (await import("@/app/api/jobs/search/route")).GET;
}, 30000);

beforeEach(() => {
  state.hang = false;
});
afterEach(() => {
  state.hang = false;
});

describe("the search route answers inside a wall-clock ceiling", () => {
  it("answers the query budget's own degraded 503 when the handler outlives the deadline", async () => {
    // The wiring, not just the helper: with no wrapper around handleSearch this request never settles.
    state.hang = true;
    const started = Date.now();
    const res = await GET(new Request("http://localhost/api/jobs/search?page=1&pageSize=25&location=San+Francisco&jobType=full-time"));
    const elapsed = Date.now() - started;
    expect(elapsed).toBeLessThan(5000);
    expect(res.status).toBe(503);
    // The header the page already reads to draw its honest card: an unexplained 502 is the bug, not the fix.
    expect(res.headers.get("x-cm-degraded")).toBe("query-timeout");
    const body = await res.json();
    expect(body.degraded).toBe(true);
    expect(body.jobs).toEqual([]);
    expect(body.totalCount).toBeNull();
    expect(body.hasNextPage).toBe(false);
    expect(body.hasMore).toBe(false);
    expect(body.nextCursor).toBeNull();
  }, 20000);

  it("leaves an answer that settles in time untouched", async () => {
    const res = await GET(new Request("http://localhost/api/jobs/search?page=1&pageSize=25&location=San+Francisco"));
    expect(res.status).toBe(200);
    expect(res.headers.get("x-cm-degraded")).toBeNull();
  }, 20000);

  it("keeps the sibling route's number", () => {
    // One number for two routes serving the same page: if it is ever wrong, it is wrong in one place.
    expect(DEFAULT_RESPONSE_DEADLINE_MS).toBe(6500);
  });
});

afterAll(() => {
  if (previousDeadline === undefined) delete process.env[SEARCH_DEADLINE_ENV];
  else process.env[SEARCH_DEADLINE_ENV] = previousDeadline;
});
