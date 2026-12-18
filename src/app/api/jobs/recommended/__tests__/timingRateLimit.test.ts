// 18 Dec: the shared rate limiter is a Supabase RPC round trip on every request, outside `db` and before anything else
// the route does. It now has a name, so a fixed per-request cost can be told apart from the pool.
import { describe, it, expect, vi, beforeAll } from "vitest";

const state = vi.hoisted(() => ({ rpcCalls: 0 }));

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
    auth: { getUser: async () => ({ data: { user: { id: "u_rate_limit" } }, error: null }) },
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
  });
  // The legacy bypass is what the main route test file switches on; the limiter has to run for its mark to exist.
  delete process.env.__CAREERMONKE_LEGACY_RATE_LIMIT;
  const mod = await import("../route");
  GET = mod.GET as any;
});

describe("recommended Server-Timing: the shared rate limiter has a name", () => {
  it("reports ratelimit;dur to a resolved reader", async () => {
    const res = await GET(new Request("http://localhost/api/jobs/recommended?page=1&pageSize=5", {
      headers: { authorization: "Bearer fixture-token" },
    }));
    const timing = res.headers.get("Server-Timing") || "";
    expect(state.rpcCalls, "the limiter RPC must actually run for this to mean anything").toBeGreaterThan(0);
    expect(timing, `header: ${timing}`).toContain("ratelimit;dur=");
  });
});
