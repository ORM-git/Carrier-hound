import { describe, it, expect, vi } from "vitest";
import { withRecommendedGuestCache } from "@/lib/cache/recommendedGuestSharedCache";
import type { RedisAdapter } from "@/lib/cache/redis";

const mem = () => {
  const m = new Map<string, string>();
  const redis = { async get(k: string) { return m.get(k) ?? null; }, async set(k: string, v: string) { m.set(k, v); return true; }, async del() { return true; }, async incr() { return 1; }, isEnabled: () => true } as unknown as RedisAdapter;
  return { m, redis };
};
const on = (extra: Record<string, string> = {}) => (n: string) => ({ RECOMMENDED_GUEST_SHARED_CACHE_ENABLED: "true", RANKING_POOL_VERSION: "wave-1", ...extra } as Record<string, string>)[n];
const body = (o: object = {}) => JSON.stringify({ jobs: [{ id: "a", matchScore: null }], totalCount: 1, personalized: false, isPro: false, page: 1, pageSize: 1, ...o });
const res = (b: string, headers: Record<string, string> = {}) => new Response(b, { status: 200, headers: { "content-type": "application/json", ...headers } });

// pageSize 1: one fake row is a full page, which is what the cache will store (a short page is never shared).
const URL_ = "https://x.test/api/jobs/recommended?pageSize=1";

describe("withRecommendedGuestCache", () => {
  it("flag OFF: handler runs every time, nothing cached", async () => {
    const { m, redis } = mem(); const h = vi.fn(async () => res(body()));
    const env = (n: string) => (n === "RANKING_POOL_VERSION" ? "wave-1" : undefined);
    await withRecommendedGuestCache(new Request(URL_), env, h, { redis });
    await withRecommendedGuestCache(new Request(URL_), env, h, { redis });
    expect(h).toHaveBeenCalledTimes(2); expect(m.size).toBe(0);
  });
  it("strict true only", async () => {
    const { m, redis } = mem(); const h = vi.fn(async () => res(body()));
    await withRecommendedGuestCache(new Request(URL_), (n) => (n === "RECOMMENDED_GUEST_SHARED_CACHE_ENABLED" ? "1" : "wave-1"), h, { redis });
    expect(m.size).toBe(0);
  });
  it("ON: guest miss stores, second guest request is a hit without running the handler; key is for the recommended route", async () => {
    const { m, redis } = mem(); const h = vi.fn(async () => res(body()));
    const a = await withRecommendedGuestCache(new Request(URL_), on(), h, { redis });
    const b = await withRecommendedGuestCache(new Request(URL_), on(), h, { redis });
    expect(h).toHaveBeenCalledTimes(1);
    expect(b.headers.get("x-cm-shared-cache")).toBe("hit");
    expect(await b.text()).toBe(await a.text());
    expect(Array.from(m.keys())[0]).toContain(encodeURIComponent("/api/jobs/recommended"));
  });
  it("a request with Authorization never reads or writes", async () => {
    const { m, redis } = mem(); const h = vi.fn(async () => res(body({ isPro: true })));
    await withRecommendedGuestCache(new Request(URL_, { headers: { authorization: "Bearer t" } }), on(), h, { redis });
    expect(m.size).toBe(0);
  });
  it("a personalised guest preview (matchScore set) is never stored", async () => {
    const { m, redis } = mem(); const h = vi.fn(async () => res(body({ jobs: [{ id: "a", matchScore: 80 }] })));
    await withRecommendedGuestCache(new Request(URL_ + "&roles=x"), on(), h, { redis });
    expect(m.size).toBe(0);
  });
  it("a degraded pool-timeout answer is never stored", async () => {
    const { m, redis } = mem(); const h = vi.fn(async () => res(body({ degraded: "pool-timeout" }), { "x-cm-degraded": "pool-timeout" }));
    await withRecommendedGuestCache(new Request(URL_), on(), h, { redis });
    expect(m.size).toBe(0);
  });
  it("different query = different entry; no data version = no cache", async () => {
    const { m, redis } = mem(); const h = vi.fn(async () => res(body()));
    await withRecommendedGuestCache(new Request(URL_), on(), h, { redis });
    await withRecommendedGuestCache(new Request(URL_ + "&page=2"), on(), h, { redis });
    expect(m.size).toBe(2);
    const m2 = mem();
    await withRecommendedGuestCache(new Request(URL_), (n) => (n === "RECOMMENDED_GUEST_SHARED_CACHE_ENABLED" ? "true" : undefined), h, { redis: m2.redis });
    expect(m2.m.size).toBe(0);
  });
  it("a short page is never stored, and a body that is not JSON still gets served", async () => {
    // Owner, 13 Dec: "list rukna nhi chyiye". A stored short body is an end-of-list served to every guest, so it is not
    // stored; the rule lives in isSharedSafeBody and never inspects the response the store is about to read.
    const { m, redis } = mem();
    const shortBody = vi.fn(async () => res(JSON.stringify({ jobs: [{ id: "a", matchScore: null }], isPro: false, page: 1, pageSize: 25 })));
    await withRecommendedGuestCache(new Request("https://x.test/api/jobs/recommended?pageSize=25"), on(), shortBody, { redis });
    expect(m.size).toBe(0);
    // A body the rule cannot read must not break the response: served as before, simply not shared.
    const broken = vi.fn(async () => res("not json at all"));
    const served = await withRecommendedGuestCache(new Request("https://x.test/api/jobs/recommended?pageSize=25"), on(), broken, { redis });
    expect(served.status).toBe(200);
    expect(await served.text()).toBe("not json at all");
    expect(m.size).toBe(0);
  });
  it("a search-route entry is never served for recommended (route is in the key)", async () => {
    const { m, redis } = mem(); const h = vi.fn(async () => res(body()));
    await withRecommendedGuestCache(new Request(URL_), on(), h, { redis });
    const k = Array.from(m.keys())[0];
    expect(k).not.toContain(encodeURIComponent("/api/jobs/search"));
  });
});
