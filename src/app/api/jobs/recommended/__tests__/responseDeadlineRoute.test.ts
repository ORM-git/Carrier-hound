import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// The measured hang, as a test: with one await on the feed path never settling, the route used to produce no
// response at all (the client's stall guard never fired because nothing aborted, and the handler's timing entry
// never finished). Each case here holds a different await open forever and requires the route to answer anyway,
// inside the budget, in a shape the client already handles.

const state = vi.hoisted(() => ({
  hangSharedLimit: false,
  hangEntitlement: false,
}));

vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

vi.mock("@/lib/api/sharedRateLimit", () => ({
  SEARCH_RATE_LIMIT: { maxRequests: 1000, windowSeconds: 60 },
  searchRateLimitStore: {},
  checkSharedRateLimit: () =>
    state.hangSharedLimit
      ? new Promise(() => {})
      : Promise.resolve({ allowed: true, retryAfter: 0, currentCount: 1, source: "shared" }),
}));

vi.mock("@/lib/billing/serverEntitlement", () => ({
  getServerEntitlement: () =>
    state.hangEntitlement ? new Promise(() => {}) : Promise.resolve({ isPro: false }),
}));

vi.mock("@supabase/supabase-js", () => {
  const builder = () => {
    const b: any = new Proxy(
      {},
      {
        get(_t, prop) {
          if (prop === "then") {
            return (resolve: any, reject: any) =>
              Promise.resolve({ data: [], error: null, count: 0 }).then(resolve, reject);
          }
          if (prop === "maybeSingle" || prop === "single") {
            return () => Promise.resolve({ data: null, error: null, count: 0 });
          }
          return () => b;
        },
      },
    );
    return b;
  };
  return {
    createClient: () => ({
      auth: {
        getUser: async () => ({ data: { user: { id: "u_deadline", email: "d@example.com", user_metadata: {} } }, error: null }),
        getSession: async () => ({ data: { session: null }, error: null }),
      },
      from: () => builder(),
      rpc: async () => ({ data: null, error: null }),
    }),
  };
});

const BUDGET_MS = 300;

let recommendedRoute: (r: Request) => Promise<Response>;

const req = () => new Request("http://localhost/api/jobs/recommended?pageSize=20", { headers: { Authorization: "Bearer tok" } });

/** The shape the client handles: a 200 with an empty list and the degraded header, never a hang. */
function expectDegradedAnswer(response: Response) {
  expect(response.status).toBe(200);
  expect(response.headers.get("x-cm-degraded")).toBe("deadline");
  expect(response.headers.get("X-CM-Request-ID")).toMatch(/^[a-f0-9-]{36}$/);
}

beforeAll(async () => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    COMPANY_GROUP_ID_SECRET: "test-hmac-secret-012345678901234567890",
    NEXT_PUBLIC_BILLING_ENABLED: "true",
  });
  recommendedRoute = (await import("@/app/api/jobs/recommended/route")).GET;
}, 30000);

beforeEach(() => {
  state.hangSharedLimit = false;
  state.hangEntitlement = false;
  process.env.RECOMMENDED_RESPONSE_DEADLINE_MS = String(BUDGET_MS);
});

afterEach(() => {
  delete process.env.RECOMMENDED_RESPONSE_DEADLINE_MS;
  vi.restoreAllMocks();
});

describe("a route that must not wait forever", () => {
  it("answers inside the budget when the shared rate-limit RPC never settles", async () => {
    state.hangSharedLimit = true;
    const started = Date.now();
    const response = await recommendedRoute(req());
    const elapsed = Date.now() - started;
    expectDegradedAnswer(response);
    await expect(response.json()).resolves.toMatchObject({ jobs: [], totalCount: null, degraded: "deadline" });
    expect(elapsed).toBeLessThan(3000);
    expect(elapsed).toBeGreaterThanOrEqual(BUDGET_MS - 50);
  });

  it("answers inside the budget when one member of the entitlement group never settles", async () => {
    state.hangEntitlement = true;
    const started = Date.now();
    const response = await recommendedRoute(req());
    const elapsed = Date.now() - started;
    expectDegradedAnswer(response);
    await expect(response.json()).resolves.toMatchObject({ jobs: [], degraded: "deadline" });
    expect(elapsed).toBeLessThan(3000);
  });

  it("emits exactly one timing finish on the deadline path, so a hung load cannot be invisible", async () => {
    state.hangEntitlement = true;
    const spy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const response = await recommendedRoute(req());
      const id = response.headers.get("X-CM-Request-ID");
      const finishes = () =>
        spy.mock.calls
          .map(([line]) => {
            try { return JSON.parse(String(line)); } catch { return null; }
          })
          .filter((row) => row?.msg === "recommended_request_timing" && row.requestId === id && row.event === "finish");
      expect(finishes()).toHaveLength(1);
      expect(finishes()[0]).toMatchObject({ status: 200 });
    } finally {
      spy.mockRestore();
    }
  });

  it("leaves no unhandled rejection behind the answer", async () => {
    state.hangEntitlement = true;
    const seen: unknown[] = [];
    const onUnhandled = (err: unknown) => seen.push(err);
    process.on("unhandledRejection", onUnhandled);
    try {
      await recommendedRoute(req());
      await new Promise((resolve) => setTimeout(resolve, 120));
      expect(seen).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  it("does not fire when the handler answers inside the budget", async () => {
    process.env.RECOMMENDED_RESPONSE_DEADLINE_MS = "8000";
    const response = await recommendedRoute(req());
    expect(response.status).toBe(200);
    expect(response.headers.get("x-cm-degraded")).toBeNull();
  });
});
