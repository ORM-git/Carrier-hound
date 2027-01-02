import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";

// Parent, 10 Dec (#1528): a page query that cannot finish must not wait out PostgREST's statement timeout and then
// re-run the same full scan in series. One deadline covers the first attempt and every retry; when it expires the
// route answers the degraded page the windowed branch already ships (the client's Retry block) rather than a page
// claiming "no matches" or waiting out the statement timeout three times over.
const state = vi.hoisted(() => ({ hang: false, statements: 0 }));

vi.mock("@supabase/supabase-js", () => {
  function from(table: string) {
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") return (res: any) => {
          if (table.startsWith("jobs")) {
            state.statements++;
            // Models a scan that outlives the budget: it never settles at all.
            if (state.hang) return new Promise(() => {});
          }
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

vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

let GET: (r: Request) => Promise<Response>;

beforeAll(async () => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    NEXT_PUBLIC_BILLING_ENABLED: "true",
    __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
    SEARCH_QUERY_BUDGET_MS: "800",
  });
  GET = (await import("@/app/api/jobs/search/route")).GET;
}, 30000);

beforeEach(() => {
  state.hang = false;
  state.statements = 0;
});

describe("search query budget (#1528)", () => {
  it("answers a degraded page when the query outlives the budget, without re-running the scan", async () => {
    state.hang = true;
    const startedAt = Date.now();
    const res = await GET(new Request("http://localhost/api/jobs/search?pageSize=25&salaryMin=100000"));
    const elapsed = Date.now() - startedAt;
    const body = await res.json();

    // 503 with the body the windowed branch already ships: one cause, one shape, on this route.
    expect(res.status).toBe(503);
    expect(res.headers.get("x-cm-degraded")).toBe("query-timeout");
    expect(body.degraded).toBe(true);
    expect(body.jobs).toEqual([]);
    expect(body.totalCount).toBeNull(); // no scope claim: the count was never established
    expect(body.nextCursor).toBeNull();
    // One statement: the deadline ends the request instead of the retry chain issuing the same scan again.
    expect(state.statements).toBe(1);
    expect(elapsed).toBeLessThan(5000);
  });

  it("names the window and the abandoned read on the 503, so db;dur=0 cannot read as a free read", async () => {
    // The response that started this (2 Jan 2027): a guest page-1 read answered 503 at 5.95s with
    // `db;dur=0;desc="reads 1 page-1-keyset"`. The zero is correct and unreadable - it is what an abandoned read looks
    // like, and it says nothing about why the read was slow. This mark says which bound closed the request and that the
    // read never returned inside it. Prove the cell by deleting the mark: the first assertion goes red.
    state.hang = true;
    const res = await GET(new Request("http://localhost/api/jobs/search?pageSize=25&salaryMin=100000"));
    const timing = res.headers.get("server-timing") || "";
    expect(timing, `server-timing: ${timing}`).toMatch(/querywindow;dur=\d+;desc="read issued not returned"/);
    // The duration is the window's own width - the configured budget here, not a statement timeout and not the
    // request's elapsed time. Pinned as a band, because the window is a number this route derives, not a constant.
    const window = Number((timing.match(/querywindow;dur=(\d+)/) || [])[1]);
    expect(window).toBeGreaterThanOrEqual(700);
    expect(window).toBeLessThan(2000);
    // And it changes nothing a reader or a cache sees.
    expect(res.status).toBe(503);
    expect(res.headers.get("x-cm-degraded")).toBe("query-timeout");
  });

  it("leaves a query that finishes inside the budget untouched", async () => {
    const res = await GET(new Request("http://localhost/api/jobs/search?pageSize=25&salaryMin=100000"));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(res.headers.get("x-cm-degraded")).toBeNull();
    expect(body.degraded).toBeFalsy();
    expect(state.statements).toBe(1);
  });
});
