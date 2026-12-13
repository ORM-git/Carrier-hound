/**
 * SEARCH_CACHE_BEFORE_LIMITER_ENABLED: a fresh guest cache hit is returned before the rate-limit RPC.
 * Real GET /api/jobs/search, in-memory Supabase fake and Redis. No DB, no network.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ rpcCalls: 0, redis: new Map<string, string>(), rows: [] as any[], eqs: [] as Array<[string, any]> }));

vi.mock("@supabase/supabase-js", () => {
  function from() {
    const b: any = new Proxy({}, {
      get(_t, p) {
        if (p === "then") return (res: any, rej: any) => Promise.resolve({ data: db.rows, error: null, count: db.rows.length }).then(res, rej);
        if (p === "maybeSingle" || p === "single") return async () => ({ data: null, error: null });
        if (p === "eq") return (col: string, val: any) => { db.eqs.push([col, val]); return b; };
        return () => b;
      },
    });
    return b;
  }
  const client = {
    from,
    rpc: async () => { db.rpcCalls++; return { data: { allowed: true, retry_after: 0, current_count: 1 }, error: null }; },
    auth: {
      getUser: async () => ({ data: { user: null }, error: { message: "invalid" } }),
      getSession: async () => ({ data: { session: null }, error: null }),
    },
  };
  return { createClient: () => client };
});
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));
vi.mock("@/lib/admin/auth", () => ({ verifyUserNotBanned: async () => ({ isBlocked: false }) }));
vi.mock("@/lib/cache/redis", async (orig) => ({
  ...(await orig<typeof import("@/lib/cache/redis")>()),
  getRedis: () => ({
    async get(k: string) { return db.redis.get(k) ?? null; },
    async set(k: string, v: string) { db.redis.set(k, v); return true; },
    async del() { return true; }, async incr() { return 1; }, isEnabled: () => true,
  }),
}));

import { GET as searchGET } from "@/app/api/jobs/search/route";
import { __setHiddenFilterForTests } from "@/lib/jobs/visibility";
import { SEARCH_CACHE_BEFORE_LIMITER_FLAG, searchCacheBeforeLimiterEnabled } from "@/lib/cache/searchCacheBeforeLimiter";
import { getFlagDefinition } from "@/lib/flags/flags";

const URL_ = "http://localhost/api/jobs/search?sortBy=newest&pageSize=10";
const guest = async () => {
  const res = await searchGET(new Request(URL_, { headers: { "x-forwarded-for": "203.0.113.9" } }));
  return { status: res.status, cache: res.headers.get("x-cm-shared-cache"), text: await res.text() };
};

beforeEach(() => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co", NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon-fake", SUPABASE_URL: "https://fake.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-fake", COMPANY_GROUP_ID_SECRET: "test-hmac-secret-012345678901234567890",
    SHARED_RESPONSE_CACHE_ENABLED: "true", RANKING_POOL_VERSION: "wave-1",
  });
  delete process.env.__CAREERMONKE_LEGACY_RATE_LIMIT;
  delete process.env[SEARCH_CACHE_BEFORE_LIMITER_FLAG];
  db.rpcCalls = 0;
  db.redis.clear();
});
afterEach(() => vi.resetModules());

describe("SEARCH_CACHE_BEFORE_LIMITER_ENABLED", () => {
  it("is registered OFF by default, strict, server-only; only 'true' enables", () => {
    expect(getFlagDefinition(SEARCH_CACHE_BEFORE_LIMITER_FLAG)).toMatchObject({ defaultEnabled: false, rule: "strict_true", scope: "server" });
    for (const v of [undefined, null, "", "TRUE", "1", "yes"]) expect(searchCacheBeforeLimiterEnabled(v as any)).toBe(false);
    expect(searchCacheBeforeLimiterEnabled("true")).toBe(true);
  });

  it("OFF: every request, hit or miss, makes the limiter RPC", async () => {
    const a = await guest();
    const b = await guest();
    expect(a.cache).toBeNull();
    expect(b.cache).toBe("hit");
    expect(db.rpcCalls).toBe(2);
  });

  it("ON: a cache hit makes no limiter RPC, a miss still does, and the body is identical", async () => {
    process.env[SEARCH_CACHE_BEFORE_LIMITER_FLAG] = "true";
    const a = await guest();
    expect(a.cache).toBeNull();
    expect(db.rpcCalls).toBe(1);
    const b = await guest();
    const c = await guest();
    expect(b.cache).toBe("hit");
    expect(c.cache).toBe("hit");
    expect(b.text).toBe(a.text);
    expect(db.rpcCalls).toBe(1);
  });

  it("ON: a request with an Authorization header is never served from the guest cache and is still limited", async () => {
    process.env[SEARCH_CACHE_BEFORE_LIMITER_FLAG] = "true";
    await guest();
    const before = db.rpcCalls;
    const res = await searchGET(new Request(URL_, { headers: { authorization: "Bearer nope", "x-forwarded-for": "203.0.113.9" } }));
    expect(res.headers.get("x-cm-shared-cache")).toBeNull();
    expect(db.rpcCalls).toBeGreaterThan(before);
  });
});

// The production path, not the boolean shortcut: the override is "probe", so hiddenFilterEnabled runs the real probe
// against the fake client (which answers "the column exists") and the route applies the filter itself. Search is the
// surface a hidden job is most likely to leak through, so this is the route that has to prove it.
describe("hidden jobs", () => {
  afterEach(() => __setHiddenFilterForTests(null));

  it("adds hidden=false through the real probe once the column exists, and nothing before it does", async () => {
    db.eqs = [];
    __setHiddenFilterForTests(false);
    expect((await guest()).status).toBe(200);
    expect(db.eqs).not.toContainEqual(["hidden", false]);

    db.eqs = [];
    // The filter only applies to the base table, and the route only picks it when the service key is configured - which
    // is the production configuration this test is standing in for.
    const previousKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
    try {
      __setHiddenFilterForTests("probe");
      // A unique query string so this call cannot be answered from the guest cache: the query builder only runs on a
      // cache miss, and the assertion is about the query the route builds.
      const miss = await searchGET(new Request(`${URL_}&q=hidden-probe-${Date.now()}`));
      expect(miss.status).toBe(200);
      expect(db.eqs).toContainEqual(["hidden", false]);
    } finally {
      if (previousKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
      else process.env.SUPABASE_SERVICE_ROLE_KEY = previousKey;
    }
  });
});
