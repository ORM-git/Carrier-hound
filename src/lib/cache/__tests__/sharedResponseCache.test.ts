import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { getFlagDefinition } from "@/lib/flags/flags";
import type { RedisAdapter } from "@/lib/cache/redis";
import {
  buildResponseKey, countryScope, isSharedSafeBody, MAX_AGE_SECONDS, normaliseQuery, readValue, SEARCH_RESPONSE_SCHEMA_VERSION,
  SHARED_RESPONSE_CACHE_FLAG, sharedSearchCache, type Tier,
} from "../sharedResponseCache";

const q = (s: string) => new URLSearchParams(s);
const base = { route: "/api/jobs/search", tier: "guest" as Tier, countryScope: "all", dataVersion: "wave-1", schemaVersion: SEARCH_RESPONSE_SCHEMA_VERSION };
const key = (o: Partial<typeof base> & { query?: URLSearchParams } = {}) => buildResponseKey({ ...base, query: q("q=engineer"), ...o });
const GUEST_BODY = JSON.stringify({ jobs: [{ id: "a", matchScore: null }], isPro: false });

function mem(fail?: "get" | "set"): RedisAdapter & { data: Map<string, string>; gets: number; sets: number } {
  const data = new Map<string, string>();
  const r = {
    data, gets: 0, sets: 0,
    async get(k: string) { r.gets++; if (fail === "get") throw new Error("down"); return data.get(k) ?? null; },
    async set(k: string, v: string) { r.sets++; if (fail === "set") throw new Error("down"); data.set(k, v); return true; },
    async del() { return true; }, async incr() { return 1; }, isEnabled: () => true,
  };
  return r;
}
const ON = { [SHARED_RESPONSE_CACHE_FLAG]: "true", RANKING_POOL_VERSION: "wave-1" } as Record<string, string>;
const envOf = (e: Record<string, string>) => (n: string) => e[n];
const req = (path: string, headers: Record<string, string> = {}) => new Request(`https://x.test${path}`, { headers });

describe("row 73: key = route + normalised query + tier + country + data version + schema version", () => {
  it("each part changes the key", () => {
    const k = key();
    expect(new Set([k, key({ route: "/api/stats" }), key({ tier: "free" }), key({ tier: "pro" }), key({ countryScope: "US" }),
      key({ dataVersion: "wave-2" }), key({ schemaVersion: "search-response-v2" }), key({ query: q("q=designer") })]).size).toBe(8);
  });
  it("query normalisation: order and empty values do not matter; real differences always do", () => {
    expect(normaliseQuery(q("a=1&b=2"))).toBe(normaliseQuery(q("b=2&a=1&c=")));
    expect(normaliseQuery(q("a=1&a=2"))).toBe(normaliseQuery(q("a=2&a=1")));
    expect(normaliseQuery(q("q=a b"))).not.toBe(normaliseQuery(q("q=a+b&x=1")));
  });
  it("no collisions: crafted values cannot spell another key", () => {
    expect(key({ query: q("q=x:t-pro") })).not.toBe(key({ tier: "pro", query: q("q=x") }));
    expect(key({ query: q("a=1&b=2") })).not.toBe(key({ query: q("a=1%26b%3D2") }));
    expect(() => key({ dataVersion: "w:1" })).toThrow();
    expect(() => key({ tier: "admin" as Tier })).toThrow();
  });
  it("country scope from the query, upper-cased; none = all", () => {
    expect(countryScope(q("country_code=us"))).toBe("US");
    expect(countryScope(q(""))).toBe("all");
  });
});

describe("row 73: tier isolation, invalidation and hard max age on read", () => {
  const want = { tier: "guest" as Tier, dataVersion: "wave-1", schemaVersion: SEARCH_RESPONSE_SCHEMA_VERSION };
  const stored = (o: Record<string, unknown> = {}) => JSON.stringify({ ...want, storedAt: 1_000, body: GUEST_BODY, ...o });
  it("a Pro or Free value is never served to a guest read (even under a colliding key)", () => {
    expect(readValue(stored({ tier: "pro" }), want, 1_001)).toBeNull();
    expect(readValue(stored({ tier: "free" }), want, 1_001)).toBeNull();
    expect(readValue(stored(), want, 1_001)).toBe(GUEST_BODY);
  });
  it("data version or schema change invalidates", () => {
    expect(readValue(stored({ dataVersion: "wave-0" }), want, 1_001)).toBeNull();
    expect(readValue(stored({ schemaVersion: "search-response-v0" }), want, 1_001)).toBeNull();
  });
  it("hard max age, and a value from the future, are misses", () => {
    expect(readValue(stored(), want, 1_000 + MAX_AGE_SECONDS * 1000 - 1)).toBe(GUEST_BODY);
    expect(readValue(stored(), want, 1_000 + MAX_AGE_SECONDS * 1000)).toBeNull();
    expect(readValue(stored(), want, 999)).toBeNull();
    expect(readValue("not json", want, 1_001)).toBeNull();
  });
  it("per-user data guard: Pro bodies and any per-user score are never shared-safe", () => {
    expect(isSharedSafeBody(GUEST_BODY)).toBe(true);
    expect(isSharedSafeBody(JSON.stringify({ jobs: [{ matchScore: 71 }], isPro: false }))).toBe(false);
    // A short page is not shared (owner, 13 Dec: "list rukna nhi chyiye"): a stored short body is an end-of-list served
    // to every guest, and the route could have filled it from a rung. The rule is here so both routes obey it.
    expect(isSharedSafeBody(JSON.stringify({ jobs: [{}], isPro: false, pageSize: 25, hasNextPage: false }))).toBe(false);
    // A short page that says more follows is not an end-of-list, so it may be shared.
    expect(isSharedSafeBody(JSON.stringify({ jobs: [{}], isPro: false, pageSize: 25, hasNextPage: true }))).toBe(true);
    expect(isSharedSafeBody(JSON.stringify({ jobs: [{}], isPro: false, pageSize: 1, hasNextPage: false }))).toBe(true);
    expect(isSharedSafeBody(JSON.stringify({ jobs: [], isPro: true }))).toBe(false);
    expect(isSharedSafeBody(JSON.stringify({ jobs: [] }))).toBe(false);
  });
});

describe("row 73: sharedSearchCache behaviour", () => {
  it("OFF (every non-'true' value): no store call, store() returns the same Response object", async () => {
    for (const v of [undefined, "", "TRUE", "1", "false"]) {
      const r = mem();
      const c = await sharedSearchCache(req("/api/jobs/search?q=a"), envOf({ ...ON, [SHARED_RESPONSE_CACHE_FLAG]: v as string }), { redis: r });
      const res = new Response(GUEST_BODY);
      expect(c.hit).toBeNull();
      expect(c.store(res)).toBe(res);
      expect(r.gets + r.sets).toBe(0);
    }
  });
  it("ON without a data version, signed-in, or single-job: bypass, store untouched", async () => {
    for (const [r0, e] of [[req("/api/jobs/search?q=a"), { [SHARED_RESPONSE_CACHE_FLAG]: "true" }], [req("/api/jobs/search?q=a", { authorization: "Bearer t" }), ON], [req("/api/jobs/search?id=j1"), ON]] as const) {
      const r = mem();
      const c = await sharedSearchCache(r0, envOf(e as Record<string, string>), { redis: r });
      const res = new Response(GUEST_BODY);
      expect(c.store(res)).toBe(res);
      expect(r.gets + r.sets).toBe(0);
    }
  });
  it("miss then hit: same body bytes, hit marked, 200", async () => {
    const r = mem();
    let t = 5_000;
    const opts = { redis: r, now: () => t };
    const miss = await sharedSearchCache(req("/api/jobs/search?q=a"), envOf(ON), opts);
    expect(miss.hit).toBeNull();
    const orig = new Response(GUEST_BODY, { status: 200 });
    expect(await miss.store(orig)).toBe(orig);
    t += 1_000;
    const hit = await sharedSearchCache(req("/api/jobs/search?q=a"), envOf(ON), opts);
    expect(hit.hit!.status).toBe(200);
    expect(await hit.hit!.text()).toBe(GUEST_BODY);
    expect(hit.hit!.headers.get("x-cm-shared-cache")).toBe("hit");
  });
  it("a new data version misses the old entry", async () => {
    const r = mem();
    await (await sharedSearchCache(req("/api/jobs/search?q=a"), envOf(ON), { redis: r })).store(new Response(GUEST_BODY));
    expect((await sharedSearchCache(req("/api/jobs/search?q=a"), envOf({ ...ON, RANKING_POOL_VERSION: "wave-2" }), { redis: r })).hit).toBeNull();
  });
  it("non-200 and per-user bodies are not stored", async () => {
    const r = mem();
    await (await sharedSearchCache(req("/api/jobs/search?q=a"), envOf(ON), { redis: r })).store(new Response(GUEST_BODY, { status: 500 }));
    await (await sharedSearchCache(req("/api/jobs/search?q=b"), envOf(ON), { redis: r })).store(new Response(JSON.stringify({ jobs: [{ matchScore: 80 }], isPro: false })));
    expect(r.sets).toBe(0);
  });
  it("cache failure falls back: get or set throwing never throws and never changes the response", async () => {
    const g = await sharedSearchCache(req("/api/jobs/search?q=a"), envOf(ON), { redis: mem("get") });
    const res = new Response(GUEST_BODY);
    expect(g.hit).toBeNull();
    expect(g.store(res)).toBe(res);
    const s = await sharedSearchCache(req("/api/jobs/search?q=a"), envOf(ON), { redis: mem("set") });
    const res2 = new Response(GUEST_BODY);
    expect(await s.store(res2)).toBe(res2);
    expect(await res2.text()).toBe(GUEST_BODY); // body still readable: only a clone was consumed
  });
  it("mutation: a store that serves any tier would be caught", () => {
    const anyTier = (raw: string) => JSON.parse(raw).body; // the fabricated shortcut
    const pro = JSON.stringify({ tier: "pro", dataVersion: "wave-1", schemaVersion: SEARCH_RESPONSE_SCHEMA_VERSION, storedAt: 1, body: "{}" });
    expect(anyTier(pro)).not.toBeNull();
    expect(readValue(pro, { tier: "guest", dataVersion: "wave-1", schemaVersion: SEARCH_RESPONSE_SCHEMA_VERSION }, 2)).toBeNull();
  });
});

describe("row 73: wiring", () => {
  it("flag registered server-side, default OFF", () => {
    expect(getFlagDefinition(SHARED_RESPONSE_CACHE_FLAG)).toMatchObject({ defaultEnabled: false, rule: "strict_true", scope: "server" });
  });
  it("search route: lookup read starts in parallel with the rate limit but is only used after it passes; store only on the final list response", () => {
    const src = readFileSync("src/app/api/jobs/search/route.ts", "utf8");
    const start = src.indexOf("const sharedCachePromise = sharedSearchCache(req, (n) => getRuntimeEnv(n, cfEnv), {");
    expect(start).toBeGreaterThan(-1);
    expect(start).toBeLessThan(src.indexOf("await checkSharedRateLimit("));
    const lookup = src.indexOf("const sharedCache = await sharedCachePromise;");
    expect(lookup).toBeGreaterThan(src.indexOf("if (!ipLimit.allowed)"));
    expect(lookup).toBeLessThan(src.indexOf('const authHeader = req.headers.get("authorization")'));
    expect(src.match(/sharedCache\.store\(/g)).toHaveLength(1);
    expect(src).toContain("return sharedCache.store(NextResponse.json({\n      ...occupationSearchFields(formattedJobs,");
  });
});
