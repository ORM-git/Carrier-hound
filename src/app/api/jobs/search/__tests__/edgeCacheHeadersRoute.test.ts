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
import { SEARCH_EDGE_CACHE_FLAG, GUEST_EDGE_CACHE_CONTROL, applyGuestEdgeCache, searchEdgeCacheEnabled } from "@/lib/cache/guestEdgeCacheHeaders";
import { getFlagDefinition } from "@/lib/flags/flags";

// pageSize 1: the fake DB answers one row, so the page is FULL and the body is shareable. A short page is never
// stored (isSharedSafeBody), and these cases are about cache headers, not page length.
const BASE = "http://localhost/api/jobs/search?sortBy=newest&pageSize=1";
const get = async (url = BASE, headers: Record<string, string> = {}) => {
  const res = await searchGET(new Request(url, { headers: { "x-forwarded-for": "203.0.113.9", ...headers } }));
  await res.text();
  return res;
};

beforeEach(() => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co", NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon-fake", SUPABASE_URL: "https://fake.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-fake", COMPANY_GROUP_ID_SECRET: "test-hmac-secret-012345678901234567890",
    SHARED_RESPONSE_CACHE_ENABLED: "true", RANKING_POOL_VERSION: "wave-1",
  });
  delete process.env.__CAREERMONKE_LEGACY_RATE_LIMIT;
  delete process.env[SEARCH_EDGE_CACHE_FLAG];
  db.rpcCalls = 0;
  db.redis.clear();
  // One seeded row for a pageSize 1 request: a FULL page, which is what the shared cache stores. A short or empty page
  // is never shared (isSharedSafeBody), and these cases are about the cache headers.
  db.rows = [{ id: "a1", title: "Frontend Engineer", company: "Acme", location: "Remote", category: "software", remote: true, remote_scope: "worldwide", country_code: "US", job_type: "full-time", verified: true, status: "active", is_active: true, source_type: "direct", posted_at: "2026-01-01T00:00:00Z", created_at: "2026-01-01T00:00:00Z", first_seen_at: "2026-01-01T00:00:00Z" }];
});
afterEach(() => vi.resetModules());

describe("SEARCH_EDGE_CACHE_ENABLED", () => {
  it("is registered OFF by default, strict, server-only; only 'true' enables", () => {
    expect(getFlagDefinition(SEARCH_EDGE_CACHE_FLAG)).toMatchObject({ defaultEnabled: false, rule: "strict_true", scope: "server" });
    for (const v of [undefined, null, "", "TRUE", "1", "yes"]) expect(searchEdgeCacheEnabled(v as any)).toBe(false);
    expect(searchEdgeCacheEnabled("true")).toBe(true);
  });

  it("OFF: no Cache-Control and no Vary on guest miss or hit", async () => {
    const miss = await get();
    const hit = await get();
    expect(miss.headers.get("cache-control")).toBeNull();
    expect(hit.headers.get("cache-control")).toBeNull();
    expect(hit.headers.get("vary")).toBeNull();
  });

  it("ON: guest page-1 miss and cache hit both carry the public s-maxage header", async () => {
    process.env[SEARCH_EDGE_CACHE_FLAG] = "true";
    const miss = await get();
    const hit = await get();
    expect(hit.headers.get("x-cm-shared-cache")).toBe("hit");
    expect(miss.headers.get("cache-control")).toBe(GUEST_EDGE_CACHE_CONTROL);
    expect(hit.headers.get("cache-control")).toBe(GUEST_EDGE_CACHE_CONTROL);
    expect(hit.headers.get("vary")).toMatch(/authorization/i);
  });

  it("ON: a request with an Authorization header never gets the public header, even right after a guest fill", async () => {
    process.env[SEARCH_EDGE_CACHE_FLAG] = "true";
    await get();
    const signedIn = await get(BASE, { authorization: "Bearer some-token" });
    expect(signedIn.headers.get("cache-control")).toBeNull();
    expect(signedIn.headers.get("x-cm-shared-cache")).toBeNull();
  });

  it("ON: page 2, cursor and id requests are not marked public", async () => {
    process.env[SEARCH_EDGE_CACHE_FLAG] = "true";
    for (const extra of ["&page=2", "&cursor=abc", "&id=00000000-0000-4000-8000-000000000001"]) {
      expect((await get(BASE + extra)).headers.get("cache-control")).toBeNull();
    }
  });
});

describe("applyGuestEdgeCache", () => {
  const req = (u = BASE, h: Record<string, string> = {}) => new Request(u, { headers: h });
  it("leaves non-200 and already-cache-controlled responses alone", () => {
    expect(applyGuestEdgeCache(req(), new Response("x", { status: 429 }), true).headers.get("cache-control")).toBeNull();
    expect(applyGuestEdgeCache(req(), new Response("x", { status: 200, headers: { "Cache-Control": "no-store" } }), true).headers.get("cache-control")).toBe("no-store");
  });
  it("flag off is the identity", () => {
    expect(applyGuestEdgeCache(req(), new Response("x"), false).headers.get("cache-control")).toBeNull();
  });
});
