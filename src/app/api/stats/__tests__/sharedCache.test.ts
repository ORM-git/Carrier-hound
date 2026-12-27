import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readStatsCache, writeStatsCache, STATS_CACHE_TTL_SECONDS } from "@/lib/cache/statsSharedCache";

const store = new Map<string, string>();
vi.mock("@/lib/cache/redis", () => ({
  getRedis: () => ({ get: async (k: string) => store.get(k) ?? null, set: async (k: string, v: string) => { store.set(k, v); return true; }, del: async () => true, incr: async () => 1, isEnabled: () => true }),
}));

describe("stats shared cache", () => {
  beforeEach(() => { store.clear(); });
  afterEach(() => { delete process.env.STATS_SHARED_CACHE_ENABLED; });

  it("flag OFF: nothing is read or written", async () => {
    await writeStatsCache("anon", { jobsToday: 5 });
    expect(store.size).toBe(0);
    expect(await readStatsCache("anon")).toBeNull();
  });

  it("flag ON: round trip, kinds are separate keys", async () => {
    process.env.STATS_SHARED_CACHE_ENABLED = "true";
    await writeStatsCache("anon", { jobsToday: 5 }, 1000);
    expect(await readStatsCache("anon", 2000)).toEqual({ jobsToday: 5 });
    expect(await readStatsCache("auth", 2000)).toBeNull();
  });

  it("flag must be exactly 'true'", async () => {
    process.env.STATS_SHARED_CACHE_ENABLED = "1";
    await writeStatsCache("anon", { jobsToday: 5 });
    expect(store.size).toBe(0);
  });

  it("entries past the TTL, in the future, or without a numeric jobsToday are misses", async () => {
    process.env.STATS_SHARED_CACHE_ENABLED = "true";
    await writeStatsCache("anon", { jobsToday: 5 }, 1000);
    expect(await readStatsCache("anon", 1000 + STATS_CACHE_TTL_SECONDS * 1000)).toBeNull();
    expect(await readStatsCache("anon", 500)).toBeNull();
    store.set("cc:v1:stats:auth:sv-1", JSON.stringify({ storedAt: 1000, body: { jobsToday: "x" } }));
    expect(await readStatsCache("auth", 1500)).toBeNull();
    store.set("cc:v1:stats:auth:sv-1", "not json");
    expect(await readStatsCache("auth", 1500)).toBeNull();
  });
});
