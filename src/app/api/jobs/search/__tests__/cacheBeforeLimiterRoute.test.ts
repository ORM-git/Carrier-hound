/**
 * SEARCH_CACHE_BEFORE_LIMITER_ENABLED: a fresh guest cache hit is returned before the rate-limit RPC.
 * Real GET /api/jobs/search, in-memory Supabase fake and Redis. No DB, no network.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ rpcCalls: 0, redis: new Map<string, string>(), rows: [] as any[] }));

vi.mock("@supabase/supabase-js", () => {
  function from() {
    const b: any = new Proxy({}, {
      get(_t, p) {
        if (p === "then") return (res: any, rej: any) => Promise.resolve({ data: db.rows, error: null, count: db.rows.length }).then(res, rej);
        if (p === "maybeSingle" || p === "single") return async () => ({ data: null, error: null });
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
import { SEARCH_CACHE_BEFORE_LIMITER_FLAG, searchCacheBeforeLimiterEnabled } from "@/lib/cache/searchCacheBeforeLimiter";
import { getFlagDefinition } from "@/lib/flags/flags";

// pageSize 1 with one seeded row: a FULL page, which is what the shared cache will store. A short or empty page is
// never shared (isSharedSafeBody), and these cases are about the limiter ordering, not page length.
const URL_ = "http://localhost/api/jobs/search?sortBy=newest&pageSize=1";
const ROW = { id: "a1", title: "Frontend Engineer", company: "Acme", location: "Remote", category: "software", remote: true, remote_scope: "worldwide", country_code: "US", job_type: "full-time", verified: true, status: "active", is_active: true, source_type: "direct", posted_at: "2026-01-01T00:00:00Z", created_at: "2026-01-01T00:00:00Z", first_seen_at: "2026-01-01T00:00:00Z" };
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
  db.rows = [ROW];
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
