// A cookie-only request is still the reader's own session (main, 20 Dec 2026). This route used to know only the
// Authorization bearer, so a browser request that carried the session cookie alone was answered as a guest: isPro
// false, userId null, "Verified Employer" and an empty salary on every row, while the page in that same session
// rendered real company names. These cells pin the three things that must be true of the cookie path: it identifies the
// reader, it does not widen the guest payload, and its answer is never servable out of a shared cache.
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  cookieUser: { id: "u-pro" } as { id: string } | null,
  isPro: true,
  cookieReads: 0,
}));

vi.mock("@supabase/supabase-js", () => {
  function from(_table: string) {
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") {
          return (res: any) => Promise.resolve({
            // A salary on the row, because the field that separates a guest from a signed-in reader is salary and a
            // fixture without one makes that assertion vacuous.
            data: [{
              id: "j1", title: "Backend Engineer", company: "Zensar", category: "engineering",
              posted_at: new Date().toISOString(), verified: true, is_active: true, status: "active", country_code: "IN",
              salary_min: 1200000, salary_max: 1800000, salary_text: "\u20b912-18 LPA", currency: "INR", salary_period: "year",
            }],
            count: 1,
            error: null,
          }).then(res);
        }
        if (prop === "maybeSingle" || prop === "single") return async () => ({ data: null, error: null });
        return () => b;
      },
    });
    return b;
  }
  const client = {
    // No bearer is ever valid here: this file is about the cookie path.
    auth: { getUser: async () => ({ data: { user: null }, error: { message: "invalid" } }) },
    from,
    rpc: async () => ({ data: { allowed: true, retry_after: 0, current_count: 1 }, error: null }),
  };
  return { createClient: () => client };
});

// The session the browser holds, read through the same server client the app uses.
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => {
    state.cookieReads += 1;
    return { auth: { getUser: async () => ({ data: { user: state.cookieUser } }) } };
  },
}));

const ent = () => ({
  isPro: state.isPro,
  status: state.isPro ? "active" : "none",
  planName: state.isPro ? "Pro" : "Free Tier",
  inGracePeriod: false,
});
// Both entry points: this base's route asks the fail-closed one, and the null-aware one lands in its own PR.
vi.mock("@/lib/billing/serverEntitlement", () => ({
  getServerEntitlement: async () => ent(),
  getServerEntitlementOrNull: async () => ent(),
}));

vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

const COOKIE = "sb-abc-auth-token=base64-eyJhY2Nlc3NfdG9rZW4iOiJ4In0%3D";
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

beforeEach(() => {
  state.cookieUser = { id: "u-pro" };
  state.isPro = true;
  state.cookieReads = 0;
});

const withCookie = (headers: Record<string, string> = {}) =>
  new Request("https://x.test/api/jobs/search?pageSize=5", { headers: { cookie: COOKIE, ...headers } });
const asGuest = () => new Request("https://x.test/api/jobs/search?pageSize=5");

describe("a request identified by its session cookie", () => {
  it("is not answered as a guest: a Pro reader gets real employers and their salary", async () => {
    const res = await search(withCookie());
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.isPro).toBe(true);
    expect(body.jobs[0].company).toBe("Zensar");
    expect(body.jobs[0].comp_masked).toBeUndefined();
    // The salary the row carries reaches the reader: this is the field a guest's row empties, so it is what proves the
    // request was identified rather than merely unmasked.
    expect(body.jobs[0].salary).not.toBe("");
    // The reader was actually read from the cookie, not guessed at.
    expect(state.cookieReads).toBe(1);
  });

  it("is never servable out of a shared cache", async () => {
    // The condition on this change: a cookie-identified answer is about one reader. If a shared cache kept it, a guest
    // could be handed a Pro payload - worse than the bug being fixed.
    const res = await search(withCookie());
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    // And a cache that stores by URL alone must not treat a stored guest copy as a hit for this request.
    expect(res.headers.get("Vary") ?? "").toContain("Cookie");
  });

  it("a guest with no cookie still gets the guest payload", async () => {
    // Do not widen this by accident: no cookie, no session read, the masked body exactly as before.
    const res = await search(asGuest());
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.isPro).toBe(false);
    expect(body.jobs[0].company).toBe("Verified Employer");
    // The fields that separate a guest from a signed-in Free reader: the pay is withheld only when there is no user.
    // All three are asserted separately, so a red names the one that stopped withholding.
    expect(body.jobs[0].salary, "salary").toBe("");
    expect(body.jobs[0].salary_display ?? null, "salary_display").toBeNull();
    expect(body.jobs[0].salary_original ?? null, "salary_original").toBeNull();
    expect(state.cookieReads).toBe(0);
  });

  it("a signed-in Free reader keeps their employer and their salary, as a Free reader does today", async () => {
    // The cookie path must not collapse Free into guest. Two fields say so: the real employer, and the salary, which is
    // the one the guest row empties. Both are asserted because either alone could pass on a fixture that does not
    // carry the other.
    state.isPro = false;
    const res = await search(withCookie());
    const body = await res.json();
    expect(body.isPro).toBe(false);
    expect(body.jobs[0].company).toBe("Zensar");
    expect(body.jobs[0].salary).not.toBe("");
  });

  it("a cookie that reads no session leaves the request a guest", async () => {
    state.cookieUser = null;
    const res = await search(withCookie());
    const body = await res.json();
    expect(body.isPro).toBe(false);
    expect(body.jobs[0].company).toBe("Verified Employer");
  });
});
