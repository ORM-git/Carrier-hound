// Row 66: a reader whose plan read failed must not be served a Free feed built from the masked pool.
//
// The route resolves the plan from a budgeted read; when that read answers nothing, the masked branch used to invent
// content for the reader - every row carrying the placeholder company and one identical score - which is fabricated
// content presented as their feed and looks broken to nobody. The honest answer is a retryable 503 that says the plan
// could not be confirmed, and the client already retries that once before showing its Retry card.
//
// Staged-inside by the doc's own rule: a failed entitlement read cannot be produced from outside the route. So the cell
// stages the read itself, and it asserts that the flag comes FROM that read rather than being a value the answer
// happens to carry - otherwise it would be a test of a test.
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  /** How the entitlement read answers: an object for a real answer, null for a read that could not answer. */
  entitlement: { isPro: false } as { isPro: boolean } | null,
  entitlementReads: 0,
}));

vi.mock("@/lib/billing/serverEntitlement", () => ({
  getServerEntitlement: async () => state.entitlement,
  getServerEntitlementOrNull: async () => {
    state.entitlementReads += 1;
    return state.entitlement;
  },
}));
vi.mock("@/lib/supabase/client", () => ({
  createClient: async () => ({ auth: { getUser: async () => ({ data: { user: { id: "u-1" } } }) } }),
}));
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

const ROW = {
  id: "j1",
  title: "Senior Frontend Engineer",
  company: "Zensar",
  company_id: "co_1",
  category: "engineering",
  remote: false,
  remote_scope: "onsite",
  job_type: "full-time",
  location: "Bengaluru, India",
  country_code: "IN",
  country: "IN",
  salary_min: 1200000,
  salary_max: 1800000,
  currency: "INR",
  salary_period: "year",
  salary_text: "12-18 LPA",
  description: "Build the feed.",
  posted_at: new Date().toISOString(),
  created_at: new Date().toISOString(),
  source: "test",
  apply_url: "https://example.test/apply",
};

vi.mock("@supabase/supabase-js", () => {
  function query() {
    const builder: any = {
      select: () => builder,
      eq: () => builder,
      neq: () => builder,
      is: () => builder,
      in: () => builder,
      or: () => builder,
      gte: () => builder,
      lte: () => builder,
      order: () => builder,
      limit: () => builder,
      range: () => Promise.resolve({ data: [ROW], error: null, count: 1 }),
      maybeSingle: () => Promise.resolve({ data: null, error: null }),
      single: () => Promise.resolve({ data: null, error: null }),
      then: (resolve: any) => resolve({ data: [ROW], error: null, count: 1 }),
    };
    return builder;
  }
  return {
    createClient: () => ({
      from: () => query(),
      rpc: async () => ({ data: null, error: null }),
      // The route verifies the bearer with the admin client before it reads anything.
      auth: { getUser: async () => ({ data: { user: { id: "u-1", email: "u1@example.test" } }, error: null }) },
    }),
  };
});

let feed: (r: Request) => Promise<Response>;
beforeAll(async () => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    COMPANY_GROUP_ID_SECRET: "group-secret-for-tests-0123456789",
    __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
  });
  feed = (await import("@/app/api/jobs/recommended/route")).GET;
}, 60000);

beforeEach(() => {
  state.entitlement = { isPro: false };
  state.entitlementReads = 0;
});

const request = () =>
  new Request("https://x.test/api/jobs/recommended?pageSize=5&category=engineering", {
    headers: { authorization: "Bearer test-token" },
  });

describe("row 66: an unreadable plan is not a Free feed", () => {
  it("answers a retryable 503 naming the unknown plan, and serves no masked rows", async () => {
    state.entitlement = null; // the read could not answer
    const res = await feed(request());
    const body = await res.json();

    expect(state.entitlementReads, "the flag was set without the read that sets it").toBeGreaterThan(0);
    expect(res.status).toBe(503);
    expect(body.degraded).toBe("entitlement-unknown");
    expect(body.entitlementUnknown).toBe(true);
    // The masked set is what a guest gets. A signed-in reader whose plan we could not read must not be handed it.
    expect(body.jobs).toEqual([]);
    expect(res.headers.get("x-cm-degraded")).toBe("entitlement-unknown");
    expect(res.headers.get("Retry-After")).toBeTruthy();
  });

  it("a readable plan still serves the feed - the 503 is not how every request is answered", async () => {
    const res = await feed(request());
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.entitlementUnknown).toBeUndefined();
    expect(Array.isArray(body.jobs)).toBe(true);
  });
});
