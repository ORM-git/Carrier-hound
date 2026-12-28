import { describe, it, expect, vi, beforeAll } from "vitest";

// Owner, 14 Dec: a token was presented and the entitlement read failed. That is "unknown", not Free. Before this the
// route caught the failure and answered isPro:false with no flag, which is a positive claim about a paying reader made
// from no evidence - the same lie as a 0% over "Fair match", in a different field.

vi.mock("@supabase/supabase-js", () => {
  function from(_table: string) {
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") {
          return (res: any, rej: any) =>
            Promise.resolve({ data: [{ id: "j1", title: "Support Engineer", company: "Acme", category: "customer-support", posted_at: new Date().toISOString(), verified: true, is_active: true, status: "active" }], count: 1, error: null }).then(res, rej);
        }
        if (prop === "select") return () => b;
        if (prop === "maybeSingle" || prop === "single") return async () => ({ data: null, error: null });
        return () => b;
      },
    });
    return b;
  }
  const client = {
    auth: { getUser: async () => ({ data: { user: { id: "u-pro" } }, error: null }) },
    from,
    rpc: async () => ({ data: { allowed: true, retry_after: 0, current_count: 1 }, error: null }),
  };
  return { createClient: () => client };
});

// The entitlement read itself throws: the route cannot know whether this reader is Pro.
const ent = vi.hoisted(() => ({ failedRead: false }));
vi.mock("@/lib/billing/serverEntitlement", () => ({
  getServerEntitlement: async () => { throw new Error("entitlement read failed"); },
  // 28 Dec 2026. The route reads the OrNull form now, and a read that FAILED answers null - it does not throw. Both
  // shapes are the same fact to the route and must land on the same "unknown" state, so the cell picks which one it
  // exercises: `failedRead` false keeps the throwing read this file has always used, true is the null a real failed
  // read answers with.
  getServerEntitlementOrNull: async () => {
    if (ent.failedRead) return null;
    throw new Error("entitlement read failed");
  },
}));

vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

let search: (r: Request) => Promise<Response>;
beforeAll(async () => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    COMPANY_GROUP_ID_SECRET: "group-secret-for-tests-0123456789",
    __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
  });
  search = (await import("@/app/api/jobs/search/route")).GET;
}, 60000);

describe("a signed-in reader whose entitlement read failed", () => {
  it("is reported as unknown, never as Free", async () => {
    const res = await search(new Request("https://x.test/api/jobs/search?pageSize=5", { headers: { Authorization: "Bearer tok" } }));
    const body = await res.json();
    expect(body.entitlementUnknown).toBe(true);
    // isPro stays false because nothing paid may be served, but the flag is what tells the card it is not a verdict.
    expect(body.isPro).toBe(false);
  });

  it("and a read that FAILED rather than threw is the same unknown, not a Free verdict", async () => {
    // The shape a real failed read answers with: null. `getServerEntitlement` would have turned it into Free before the
    // route ever saw it, which is how a paying reader was served masked results with nothing said about why.
    ent.failedRead = true;
    try {
      const res = await search(new Request("https://x.test/api/jobs/search?pageSize=5", { headers: { Authorization: "Bearer tok" } }));
      const body = await res.json();
      expect(body.entitlementUnknown, "a failed read was reported as a Free verdict").toBe(true);
      expect(body.isPro).toBe(false);
    } finally {
      ent.failedRead = false;
    }
  });

  it("a guest is still plainly Free: no token, no unknown", async () => {
    const res = await search(new Request("https://x.test/api/jobs/search?pageSize=5"));
    const body = await res.json();
    expect(body.entitlementUnknown).toBeUndefined();
    expect(body.isPro).toBe(false);
  });
});
