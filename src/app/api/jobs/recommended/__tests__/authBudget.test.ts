// 18 Dec: `supabaseAdmin.auth.getUser(token)` was the one call in the prepool block with no budget, while every read
// beside it fell back on PREPOOL_READ_BUDGET_MS. A hung auth server held the whole feed request open. It takes the same
// budget now, and answers a retryable 503 rather than a guest-shaped feed - a Pro reader shown locked rows and no
// scores is a wrong statement about their own account, not a degradation.
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";

const state = vi.hoisted(() => ({ hangAuth: false }));

vi.mock("@supabase/supabase-js", () => {
  function from() {
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") return (res: any) => Promise.resolve({ data: [], count: 0, error: null }).then(res);
        if (prop === "maybeSingle" || prop === "single") return async () => ({ data: null, error: null });
        return () => b;
      },
    });
    return b;
  }
  const client = {
    auth: {
      getUser: async () => {
        if (state.hangAuth) return new Promise(() => {});
        return { data: { user: { id: "u_auth_budget" } }, error: null };
      },
    },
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
    // The smallest budget the route allows, so the case is fast and still exercises the real settle path.
    RECOMMENDED_PREPOOL_BUDGET_MS: "200",
  });
  delete process.env.__CAREERMONKE_LEGACY_RATE_LIMIT;
  const mod = await import("../route");
  GET = mod.GET as any;
});

beforeEach(() => { state.hangAuth = false; });

const feed = () => GET(new Request("http://localhost/api/jobs/recommended?page=1&pageSize=5", {
  headers: { authorization: "Bearer fixture-token" },
}));

describe("recommended: the session check runs on the prepool budget", () => {
  it("answers a retryable 503 instead of holding the request when auth never comes back", async () => {
    state.hangAuth = true;
    const started = Date.now();
    const res = await feed();
    const elapsed = Date.now() - started;
    expect(res.status, "a hung session check must not become a guest feed").toBe(503);
    expect(res.headers.get("x-cm-degraded")).toBe("auth-timeout");
    expect(res.headers.get("Retry-After")).toBe("2");
    expect(res.headers.get("Server-Timing") || "").toMatch(/prepoolauth;dur=\d+;desc="timeout"/);
    // Bounded by the budget, not by the auth server: 200ms budget plus room for the rest of the request.
    expect(elapsed, `took ${elapsed}ms`).toBeLessThan(3000);
  }, 20000);

  it("serves the feed normally when auth answers inside the budget", async () => {
    const res = await feed();
    expect(res.status).toBe(200);
    expect(res.headers.get("x-cm-degraded")).toBeNull();
    const body = await res.json();
    expect(Array.isArray(body.jobs)).toBe(true);
  }, 20000);
});
