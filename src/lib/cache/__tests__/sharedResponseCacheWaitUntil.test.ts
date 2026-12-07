import { describe, expect, it } from "vitest";
import type { RedisAdapter } from "@/lib/cache/redis";
import { SHARED_RESPONSE_CACHE_FLAG, sharedSearchCache } from "../sharedResponseCache";

// With opts.waitUntil the Redis write runs after the response is returned: a cache miss does not wait for it.

const GUEST_BODY = JSON.stringify({ jobs: [{ id: "a", matchScore: null }], isPro: false });
const ON = { [SHARED_RESPONSE_CACHE_FLAG]: "true", RANKING_POOL_VERSION: "wave-1" } as Record<string, string>;
const envOf = (e: Record<string, string>) => (n: string) => e[n];
const req = () => new Request("https://x.test/api/jobs/search?q=a");

function slowRedis(opts: { failSet?: boolean } = {}) {
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const data = new Map<string, string>();
  const r = {
    data, sets: 0, finished: 0, release,
    async get(k: string) { return data.get(k) ?? null; },
    async set(k: string, v: string) { r.sets++; await gate; if (opts.failSet) throw new Error("down"); data.set(k, v); r.finished++; return true; },
    async del() { return true; }, async incr() { return 1; }, isEnabled: () => true,
  };
  return r as typeof r & RedisAdapter;
}

describe("sharedSearchCache store with waitUntil", () => {
  it("returns the same Response before the Redis write finishes, then the write completes", async () => {
    const redis = slowRedis();
    const pending: Promise<unknown>[] = [];
    const c = await sharedSearchCache(req(), envOf(ON), { redis, waitUntil: (p) => { pending.push(p); } });
    const res = new Response(GUEST_BODY, { status: 200 });
    const out = await c.store(res); // would hang forever if it waited for the gated write
    expect(out).toBe(res);
    expect(await res.text()).toBe(GUEST_BODY); // body still readable: only a clone was consumed
    expect(pending).toHaveLength(1);
    expect(redis.finished).toBe(0);
    redis.release();
    await Promise.all(pending);
    expect(redis.sets).toBe(1);
    expect(redis.finished).toBe(1);
  });
  it("a failing write never rejects waitUntil or changes the response", async () => {
    const redis = slowRedis({ failSet: true });
    const pending: Promise<unknown>[] = [];
    const c = await sharedSearchCache(req(), envOf(ON), { redis, waitUntil: (p) => { pending.push(p); } });
    const res = new Response(GUEST_BODY);
    expect(await c.store(res)).toBe(res);
    redis.release();
    await expect(Promise.all(pending)).resolves.toBeDefined();
  });
  it("a throwing waitUntil falls back to waiting for the write", async () => {
    const redis = slowRedis();
    const c = await sharedSearchCache(req(), envOf(ON), { redis, waitUntil: () => { throw new Error("no ctx"); } });
    const res = new Response(GUEST_BODY);
    const done = c.store(res);
    redis.release();
    expect(await done).toBe(res);
    expect(redis.finished).toBe(1);
  });
  it("without waitUntil it still waits for the write (old behaviour)", async () => {
    const redis = slowRedis();
    const c = await sharedSearchCache(req(), envOf(ON), { redis });
    const res = new Response(GUEST_BODY);
    const done = c.store(res);
    redis.release();
    expect(await done).toBe(res);
    expect(redis.finished).toBe(1);
  });
  it("non-200 and per-user bodies are not stored", async () => {
    const redis = slowRedis();
    redis.release();
    const pending: Promise<unknown>[] = [];
    const c = await sharedSearchCache(req(), envOf(ON), { redis, waitUntil: (p) => { pending.push(p); } });
    await c.store(new Response(GUEST_BODY, { status: 500 }));
    await c.store(new Response(JSON.stringify({ jobs: [{ matchScore: 80 }], isPro: false })));
    await Promise.all(pending);
    expect(redis.sets).toBe(0);
  });
});
