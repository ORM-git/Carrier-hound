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
  verifiedTokens: [] as string[],
  acceptedTokens: [] as string[],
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
              posted_at: "2026-01-01T00:00:00.000Z", verified: true, is_active: true, status: "active", country_code: "IN",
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
    // The auth server verifies whatever token it is given; here the one inside the session cookie is the valid one and
    // a bearer is not. This is the same call the bearer path makes - the cookie path differs only in where the token
    // came from (22 Dec).
    auth: { getUser: async (token: string) => {
      state.verifiedTokens.push(token);
      return { data: { user: token === SESSION_TOKEN || state.acceptedTokens.includes(token) ? state.cookieUser : null }, error: null };
    } },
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

/** The session token the cookie below carries: base64-{"access_token":"x"} */
const SESSION_TOKEN = "x";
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
  state.verifiedTokens = [];
  state.acceptedTokens = [];
});

const withCookie = (headers: Record<string, string> = {}) =>
  new Request("https://x.test/api/jobs/search?pageSize=5", { headers: { cookie: COOKIE, ...headers } });
const asGuest = () => new Request("https://x.test/api/jobs/search?pageSize=5");
const jwt = (payload: Record<string, unknown>) => {
  const encoded = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `e30.${encoded}.signature`;
};
const cookieForToken = (token: string) => {
  const session = Buffer.from(JSON.stringify({ access_token: token })).toString("base64url");
  return new Request("https://x.test/api/jobs/search?pageSize=5", {
    headers: { cookie: `sb-abc-auth-token=base64-${session}` },
  });
};
const chunkedCookieForToken = (token: string) => {
  const raw = encodeURIComponent(JSON.stringify({ access_token: token }));
  const tokenStart = raw.indexOf(token);
  const splitAt = tokenStart + Math.floor(token.length / 2);
  return new Request("https://x.test/api/jobs/search?pageSize=5", {
    headers: {
      cookie: `sb-abc-auth-token.0=${raw.slice(0, splitAt)}; sb-abc-auth-token.1=${raw.slice(splitAt)}`,
    },
  });
};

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
    // The reader was actually read from the cookie's token, through the same call the bearer path makes.
    expect(state.verifiedTokens).toContain(SESSION_TOKEN);
  });

  it("valid unexpired token calls getUser and serves the reader as signed in", async () => {
    // Red mutation: skip auth for every JWT (or invert the future-expiry check); this must stop verifying the valid reader.
    const token = jwt({ exp: Math.floor(Date.now() / 1000) + 3600 });
    state.acceptedTokens.push(token);
    const res = await search(cookieForToken(token));
    const body = await res.json();
    expect(state.verifiedTokens).toEqual([token]);
    expect(body.isPro).toBe(true);
    expect(body.jobs[0].company).toBe("Zensar");
    expect(body.jobs[0].salary).not.toBe("");
  });

  it("skips auth for a clearly expired token and returns the same guest body as the slow path", async () => {
    // Red mutation: remove or weaken the exp <= now - 60s guard; getUser must then be observed for this token.
    state.cookieUser = null;
    const token = jwt({ exp: Math.floor(Date.now() / 1000) - 120 });
    const stale = await search(cookieForToken(token));
    const staleBody = await stale.json();
    expect(state.verifiedTokens).toEqual([]);

    // A token with no exp exercises the existing slow-path guest behavior for the identical URL and response shape.
    const noExpToken = jwt({ sub: "guest-reference" });
    const slowPath = await search(cookieForToken(noExpToken));
    const slowPathBody = await slowPath.json();
    expect(state.verifiedTokens).toEqual([noExpToken]);
    expect(staleBody).toEqual(slowPathBody);
    expect(staleBody.isPro).toBe(false);
    expect(staleBody.jobs[0].company).toBe("Verified Employer");
  });

  it("calls getUser when the JWT has no exp", async () => {
    // Red mutation: treat a missing exp as expired; the no-exp token must still reach auth.
    state.cookieUser = null;
    const token = jwt({ sub: "no-exp" });
    await search(cookieForToken(token));
    expect(state.verifiedTokens).toEqual([token]);
  });

  it("calls getUser for malformed JWT payloads without throwing", async () => {
    // Red mutation: decode/parse without a catch, or treat a truncated payload as expired; auth must run and the route must answer.
    state.cookieUser = null;
    const validToken = jwt({ exp: Math.floor(Date.now() / 1000) - 120, filler: "x".repeat(128) });
    const [header, payload, signature] = validToken.split(".");
    const token = `${header}.${payload.slice(0, -3)}.${signature}`;
    const res = await search(chunkedCookieForToken(token));
    expect(res.status).toBe(200);
    expect(state.verifiedTokens).toEqual([token]);
  });

  it("calls getUser when exp falls inside the one-minute allowance", async () => {
    // Red mutation: shrink the 60-second allowance; a token only 30 seconds expired must still reach auth.
    state.cookieUser = null;
    const token = jwt({ exp: Math.floor(Date.now() / 1000) - 30 });
    await search(cookieForToken(token));
    expect(state.verifiedTokens).toEqual([token]);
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
