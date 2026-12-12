import { describe, expect, it } from "vitest";
import type { RedisAdapter } from "@/lib/cache/redis";
import {
  GUEST_RANKED_LIST_MAX_ENTRIES,
  GUEST_RANKED_LIST_REDIS_PREFIX,
  GUEST_RANKED_LIST_REDIS_TTL_SECONDS,
  GUEST_RANKED_LIST_TTL_MS,
  GuestRankedListCache,
  createGuestRankedListStore,
  guestRankedListKey,
} from "../guestRankedListCache";

describe("guestRankedListCache (guest continuation-page fix)", () => {
  it("returns the cached id order inside the TTL", () => {
    const c = new GuestRankedListCache(() => 1000);
    c.set("k", ["a", "b", "c"]);
    expect(c.get("k")).toEqual(["a", "b", "c"]);
  });

  it("expires entries at the TTL and forgets them", () => {
    let t = 1000;
    const c = new GuestRankedListCache(() => t);
    c.set("k", ["a"]);
    t += GUEST_RANKED_LIST_TTL_MS - 1;
    expect(c.get("k")).toEqual(["a"]);
    t += 1;
    expect(c.get("k")).toBeNull();
    expect(c.size).toBe(0);
  });

  it("never hands a caller the stored array to mutate", () => {
    const c = new GuestRankedListCache(() => 1000);
    const ids = ["a", "b"];
    c.set("k", ids);
    ids.push("x");
    expect(c.get("k")).toEqual(["a", "b"]);
  });

  it("evicts the oldest insert past the entry bound", () => {
    const c = new GuestRankedListCache(() => 1000);
    for (let i = 0; i < GUEST_RANKED_LIST_MAX_ENTRIES + 5; i++) c.set(`k${i}`, [`id${i}`]);
    expect(c.size).toBe(GUEST_RANKED_LIST_MAX_ENTRIES);
    expect(c.get("k0")).toBeNull();
    expect(c.get(`k${GUEST_RANKED_LIST_MAX_ENTRIES + 4}`)).not.toBeNull();
  });

  it("key covers table, params and answers hash", () => {
    const base = { targetTable: "jobs", paramsSignature: "a=1", answersHash: "h" };
    const k = guestRankedListKey(base);
    expect(guestRankedListKey({ ...base })).toBe(k);
    expect(guestRankedListKey({ ...base, targetTable: "jobs_public" })).not.toBe(k);
    expect(guestRankedListKey({ ...base, paramsSignature: "a=2" })).not.toBe(k);
    expect(guestRankedListKey({ ...base, answersHash: "h2" })).not.toBe(k);
  });
});

describe("createGuestRankedListStore (Redis tier for guest continuation pages)", () => {
  function fakeRedis(initial: Record<string, string> = {}) {
    const data = new Map(Object.entries(initial));
    const calls: Array<{ op: string; key: string; exSeconds?: number }> = [];
    const adapter: RedisAdapter = {
      async get(key) { calls.push({ op: "get", key }); return data.get(key) ?? null; },
      async set(key, value, opts) { calls.push({ op: "set", key, exSeconds: opts?.exSeconds }); data.set(key, value); return true; },
      async del() { return true; },
      async incr() { return null; },
      async scan() { return { cursor: "0", keys: [] }; },
      async delMany() { return 0; },
      isEnabled() { return true; },
    };
    return { adapter, data, calls };
  }

  it("serves a Redis hit and backfills the in-process tier", async () => {
    const memory = new GuestRankedListCache(() => 1000);
    const redis = fakeRedis({ [GUEST_RANKED_LIST_REDIS_PREFIX + "k"]: JSON.stringify(["a", "b"]) });
    const store = createGuestRankedListStore({ redis: redis.adapter, memory });
    expect(await store.get("k")).toEqual(["a", "b"]);
    expect(memory.get("k")).toEqual(["a", "b"]); // follow-up pages on this instance skip Redis
    expect(redis.calls).toHaveLength(1); // second read never left the process
    expect(await store.get("k")).toEqual(["a", "b"]);
    expect(redis.calls).toHaveLength(1);
  });

  it("writes through to Redis with the guest TTL", async () => {
    const memory = new GuestRankedListCache(() => 1000);
    const redis = fakeRedis();
    const store = createGuestRankedListStore({ redis: redis.adapter, memory });
    await store.set("k", ["a"]);
    expect(redis.data.get(GUEST_RANKED_LIST_REDIS_PREFIX + "k")).toBe(JSON.stringify(["a"]));
    expect(redis.calls[0]).toEqual({ op: "set", key: GUEST_RANKED_LIST_REDIS_PREFIX + "k", exSeconds: GUEST_RANKED_LIST_REDIS_TTL_SECONDS });
    expect(memory.get("k")).toEqual(["a"]);
  });

  it("treats corrupt Redis bytes as a miss", async () => {
    const memory = new GuestRankedListCache(() => 1000);
    const redis = fakeRedis({ [GUEST_RANKED_LIST_REDIS_PREFIX + "k"]: "{not json" });
    const store = createGuestRankedListStore({ redis: redis.adapter, memory });
    expect(await store.get("k")).toBeNull();
    redis.data.set(GUEST_RANKED_LIST_REDIS_PREFIX + "k2", JSON.stringify({ ids: ["a"] }));
    expect(await store.get("k2")).toBeNull();
  });

  it("fails open when Redis errors: read is a miss, write keeps the in-process tier", async () => {
    const memory = new GuestRankedListCache(() => 1000);
    const failing: RedisAdapter = {
      async get() { return null; }, // adapter contract: failures resolve to null
      async set() { return false; },
      async del() { return false; },
      async incr() { return null; },
      async scan() { return { cursor: "0", keys: [] }; },
      async delMany() { return 0; },
      isEnabled() { return true; },
    };
    const store = createGuestRankedListStore({ redis: failing, memory });
    expect(await store.get("k")).toBeNull();
    await store.set("k", ["a"]);
    expect(memory.get("k")).toEqual(["a"]);
  });
});
