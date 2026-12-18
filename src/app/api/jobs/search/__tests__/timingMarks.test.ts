// 18 Dec: two costs on the search path had no name. The shared rate limiter is a Supabase RPC round trip on every
// request, outside `db`; the plain scan returned its builder un-wrapped, so the request that did the most database
// work reported db;dur=0. Measured live: a page of rows in 1.7s with db 0, and a query that matched nothing in 1.1s
// with db 0. These assertions bind the marks and the count.
import { describe, it, expect, vi, beforeAll } from "vitest";

const state = vi.hoisted(() => ({ rows: 0, rpcCalls: 0 }));

vi.mock("@supabase/supabase-js", () => {
  function from(table: string) {
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") return (res: any) => {
          const data = table.startsWith("jobs") && state.rows > 0
            ? Array.from({ length: state.rows }, (_, i) => ({
                id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
                title: `Backend Engineer ${i + 1}`,
                company: "Fixture Co",
                company_id: "11111111-1111-4111-8111-111111111111",
                location: "Remote",
                country: "India",
                country_code: "IN",
                posted_at: new Date(Date.now() - (i + 1) * 60000).toISOString(),
                created_at: new Date(Date.now() - (i + 1) * 60000).toISOString(),
                apply_url: `https://example.invalid/${i + 1}`,
                description: "Fixture",
                skills: ["TypeScript"],
                status: "active",
                is_active: true,
                verified: true,
                remote: true,
              }))
            : [];
          // A real query takes time; a mock that resolves in the same millisecond cannot show whether its time was
          // counted. 15ms is enough to be visible in Date.now() without slowing the suite.
          const delay = table.startsWith("jobs") ? 15 : 0;
          return new Promise((resolve) => setTimeout(() => resolve({ data, count: data.length, error: null }), delay)).then(res);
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
    rpc: async () => { state.rpcCalls += 1; return { data: { allowed: true, retry_after: 0, current_count: 1 }, error: null }; },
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
    SEARCH_QUERY_BUDGET_MS: "8000",
  });
  // The limiter has to run for its mark to exist: the legacy bypass is what the other route tests switch on.
  delete process.env.__CAREERMONKE_LEGACY_RATE_LIMIT;
  const mod = await import("../route");
  GET = mod.GET as any;
});

const timingOf = (res: Response) => res.headers.get("Server-Timing") || "";

describe("search Server-Timing: the rate limiter and the scan have names", () => {
  it("names the shared rate limiter, which runs before anything else on every request", async () => {
    state.rows = 10;
    const res = await GET(new Request("http://localhost/api/jobs/search?q=engineer&pageSize=10"));
    const timing = timingOf(res);
    expect(state.rpcCalls, "the limiter RPC must actually run for this to mean anything").toBeGreaterThan(0);
    expect(timing, `header: ${timing}`).toMatch(/ratelimit;dur=\d+/);
  });

  it("counts the plain scan in db, so a page of rows cannot report zero database time", async () => {
    state.rows = 10;
    const res = await GET(new Request("http://localhost/api/jobs/search?q=data%20scientist&pageSize=10"));
    const timing = timingOf(res);
    const db = Number((timing.match(/db;dur=(\d+)/) || [])[1]);
    expect(Number.isFinite(db), `header: ${timing}`).toBe(true);
    // The scan returned rows through the un-wrapped branch before this change: db read 0 while the page was built.
    expect(db, `header: ${timing}`).toBeGreaterThan(0);
  });

  it("names the shared rows cache read, with the side it answered on", async () => {
    state.rows = 10;
    const res = await GET(new Request("http://localhost/api/jobs/search?q=nurse&pageSize=10"));
    const timing = timingOf(res);
    expect(timing, `header: ${timing}`).toMatch(/rowscache;dur=\d+;desc="(hit|miss)"/);
  });
});
