import { describe, expect, it } from "vitest";
import { MAX_AGE_SECONDS, STALE_MAX_AGE_SECONDS, readEntry, readValue, sharedSearchCache } from "@/lib/cache/sharedResponseCache";

// Stale-while-revalidate for the guest search cache: past MAX_AGE_SECONDS an entry is served once, only when the
// caller opts in (it has a waitUntil to refresh it). Tier, data version and schema checks are unchanged.
const want = { tier: "guest" as const, dataVersion: "wave-1", schemaVersion: "search-response-v1" };
const BODY = JSON.stringify({ isPro: false, jobs: [{ id: "a", matchScore: null }] });
const stored = (over: Record<string, unknown> = {}) => JSON.stringify({ ...want, storedAt: 0, body: BODY, ...over });
const at = (sec: number) => sec * 1000;

describe("readEntry", () => {
  it("fresh inside MAX_AGE_SECONDS, stale until STALE_MAX_AGE_SECONDS, then gone", () => {
    // An entry written before headers were stored carries none: the body is served, nothing is invented.
    expect(readEntry(stored(), want, at(MAX_AGE_SECONDS - 1))).toEqual({ body: BODY, fresh: true, headers: {}, originRequestId: null });
    expect(readEntry(stored(), want, at(MAX_AGE_SECONDS + 1))).toEqual({ body: BODY, fresh: false, headers: {}, originRequestId: null });
    expect(readEntry(stored(), want, at(STALE_MAX_AGE_SECONDS + 1))).toBeNull();
  });
  it("readValue keeps its old rule: nothing past MAX_AGE_SECONDS", () => {
    expect(readValue(stored(), want, at(MAX_AGE_SECONDS + 1))).toBeNull();
  });
  it("tier, data version and schema mismatches are misses even when young", () => {
    expect(readEntry(stored({ tier: "pro" }), want, 1)).toBeNull();
    expect(readEntry(stored({ dataVersion: "wave-0" }), want, 1)).toBeNull();
    expect(readEntry(stored({ schemaVersion: "search-response-v0" }), want, 1)).toBeNull();
  });
});

describe("sharedSearchCache allowStale", () => {
  const env = (n: string) => ({ SHARED_RESPONSE_CACHE_ENABLED: "true", RANKING_POOL_VERSION: "wave-1" } as Record<string, string>)[n];
  const redisWith = (raw: string | null, sets: Array<{ ttl?: number }> = []) => ({
    async get() { return raw; },
    async set(_k: string, _v: string, o?: { exSeconds?: number }) { sets.push({ ttl: o?.exSeconds }); return true; },
    async del() { return true; }, async incr() { return 1; }, isEnabled: () => true,
  }) as never;
  const req = () => new Request("https://x.test/api/jobs/search?page=1");
  const old = () => stored({ storedAt: 0 });

  it("default: a stale entry is a plain miss, as before", async () => {
    const c = await sharedSearchCache(req(), env, { redis: redisWith(old()), now: () => at(MAX_AGE_SECONDS + 5) });
    expect(c.hit).toBeNull();
    expect(c.stale ?? null).toBeNull();
  });
  it("allowStale: a stale entry comes back as `stale` with the stale header, not as `hit`", async () => {
    const c = await sharedSearchCache(req(), env, { redis: redisWith(old()), now: () => at(MAX_AGE_SECONDS + 5), allowStale: true });
    expect(c.hit).toBeNull();
    expect(c.stale?.headers.get("x-cm-shared-cache")).toBe("stale");
    expect(await c.stale!.text()).toBe(BODY);
  });
  it("allowStale: a fresh entry is still a normal hit", async () => {
    const c = await sharedSearchCache(req(), env, { redis: redisWith(old()), now: () => at(5), allowStale: true });
    expect(c.hit?.headers.get("x-cm-shared-cache")).toBe("hit");
    expect(c.stale ?? null).toBeNull();
  });
  it("skipRead ignores the stored entry; the store keeps the longer TTL only with allowStale", async () => {
    const sets: Array<{ ttl?: number }> = [];
    const c = await sharedSearchCache(req(), env, { redis: redisWith(old(), sets), now: () => at(5), allowStale: true, skipRead: true });
    expect(c.hit).toBeNull();
    await c.store(new Response(BODY, { status: 200 }));
    expect(sets).toEqual([{ ttl: STALE_MAX_AGE_SECONDS }]);
    const sets2: Array<{ ttl?: number }> = [];
    const d = await sharedSearchCache(req(), env, { redis: redisWith(null, sets2), now: () => at(5) });
    await d.store(new Response(BODY, { status: 200 }));
    expect(sets2).toEqual([{ ttl: MAX_AGE_SECONDS }]);
  });
  it("a Pro body is never stored, stale mode or not", async () => {
    const sets: Array<{ ttl?: number }> = [];
    const c = await sharedSearchCache(req(), env, { redis: redisWith(null, sets), now: () => at(5), allowStale: true });
    await c.store(new Response(JSON.stringify({ isPro: true, jobs: [] }), { status: 200 }));
    expect(sets).toEqual([]);
  });
  it("a request with Authorization bypasses the cache entirely, stale included", async () => {
    const r = new Request("https://x.test/api/jobs/search", { headers: { authorization: "Bearer t" } });
    const c = await sharedSearchCache(r, env, { redis: redisWith(old()), now: () => at(MAX_AGE_SECONDS + 5), allowStale: true });
    expect(c.hit).toBeNull();
    expect(c.stale ?? null).toBeNull();
  });
});
