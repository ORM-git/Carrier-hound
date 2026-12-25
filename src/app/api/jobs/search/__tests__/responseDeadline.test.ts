// 17 Dec: the page's own feed request had no wall-clock deadline. Measured on build 0c0f80fb9524, a first load ran
// 36,951ms and the platform answered 502 - a failure the client reads as a network error, with no card and no notice.
// The recommended feed has been wrapped in one deadline since 10-11 Dec; search never was. Its per-stage budgets add
// up, and the awaits above the query budget (auth.getUser, entitlement, preferences, resume) have no budget at all.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_RESPONSE_DEADLINE_MS, SEARCH_DEFAULT_RESPONSE_DEADLINE_MS, SEARCH_DEADLINE_ENV, cutReasonFor } from "@/lib/api/responseDeadline";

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
  it("answers its own deadline when the handler outlives it, and the wrapper stays a backstop", async () => {
    // Contract change (18 Dec), stated so it can be checked against the diff rather than read as a bent assertion.
    // OLD: when the handler outlived the deadline, the WRAPPER's timer answered with x-cm-degraded: query-timeout, a
    // response with no Server-Timing and no rows. That was the normal answer on the slow path in production - every
    // 503 at 6.6s tonight was that response - so the failure was indistinguishable from a slow query.
    // NEW: the handler races its whole body against the same deadline and answers first, with x-cm-degraded:
    // handler-deadline and its own Server-Timing mark. The wrapper's timer keeps a 500ms grace and only fires if the
    // handler failed outright, in which case it now says wrapper-deadline. Why the new one is right: a bound that
    // cannot pre-empt a single statement must still produce an observable answer, and the answer has to say which
    // bound fired. The reason stays a 503 with the degraded body, so the page draws the same card it already draws.
    state.hang = true;
    const started = Date.now();
    const res = await GET(new Request("http://localhost/api/jobs/search?page=1&pageSize=25&location=San+Francisco&jobType=full-time"));
    const elapsed = Date.now() - started;
    expect(elapsed).toBeLessThan(5000);
    expect(res.status).toBe(503);
    expect(res.headers.get("x-cm-degraded")).toBe("handler-deadline");
    // The mark that told us nothing at 6.6s is now present on both the handler's answer and the backstop.
    expect(res.headers.get("server-timing")).toContain("handler-deadline");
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

  it("names one reason for a cut page, and the deadline wins when both fired", () => {
    // The body and the header used to carry separate expressions: the body spread partialReason twice so the later
    // (deadline) spread won, while the header's ternary put budget first. A read that both cut and timed out therefore
    // said "deadline" in the body and "budget" in the header. One expression, so they cannot disagree, and the
    // both-true case is the only one that pins the precedence - without it, either order passes.
    expect(cutReasonFor(false, false)).toBeNull();
    expect(cutReasonFor(true, false)).toBe("budget");
    expect(cutReasonFor(false, true)).toBe("deadline");
    expect(cutReasonFor(true, true)).toBe("deadline");
    // The third cut, and its place in the order (20 Dec): a dropped rung is a cut of its own, and where the scan also ran
    // out of budget the scan's bound is the fact worth naming. Without these lines the precedence is a comment.
    expect(cutReasonFor(false, false, true)).toBe("ladder");
    expect(cutReasonFor(true, false, true)).toBe("budget");
    expect(cutReasonFor(false, true, true)).toBe("deadline");
    expect(cutReasonFor(false, false, false)).toBeNull();
  });

  it("keeps the sibling route's number", () => {
    // One number for two routes serving the same page: if it is ever wrong, it is wrong in one place. They are two
    // constants so either route can move on its own evidence - this cell is what keeps them equal while they should be
    // equal, and it is the cell that reds if only one of them is raised.
    expect(DEFAULT_RESPONSE_DEADLINE_MS).toBe(9000);
    expect(SEARCH_DEFAULT_RESPONSE_DEADLINE_MS).toBe(DEFAULT_RESPONSE_DEADLINE_MS);
  });
});

afterAll(() => {
  if (previousDeadline === undefined) delete process.env[SEARCH_DEADLINE_ENV];
  else process.env[SEARCH_DEADLINE_ENV] = previousDeadline;
});
