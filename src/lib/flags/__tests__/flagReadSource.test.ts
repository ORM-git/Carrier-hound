import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { _resetFlagOverridesCache, loadFlagOverrides, runtimeFlagOn, type FlagReadSource } from "../flagOverrides";
import { resetRedisForTests } from "@/lib/cache/redis";

/**
 * The `flags` mark's desc, which says which of three a flag read paid for (17 Dec).
 *
 * The read was measured at 261-429ms on five of ten cold samples WITH the shared copy configured and a 300s TTL, so a
 * duration alone cannot say whether the Redis GET is slow, the key keeps missing, or the GET is failing and falling
 * through. These cases pin the three labels to the three branches, and pin that the label is the only thing that
 * changed: the same rows come back, and a caller that passes no callback sees exactly what it saw before.
 */
describe("flag read source", () => {
  const savedUrl = process.env.UPSTASH_REDIS_REST_URL;
  const savedToken = process.env.UPSTASH_REDIS_REST_TOKEN;

  const configureShared = () => {
    process.env.UPSTASH_REDIS_REST_URL = "https://example.upstash.io";
    process.env.UPSTASH_REDIS_REST_TOKEN = "tok";
    resetRedisForTests();
  };
  const unconfigureShared = () => {
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;
    resetRedisForTests();
  };

  beforeEach(() => {
    _resetFlagOverridesCache();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    if (savedUrl === undefined) delete process.env.UPSTASH_REDIS_REST_URL;
    else process.env.UPSTASH_REDIS_REST_URL = savedUrl;
    if (savedToken === undefined) delete process.env.UPSTASH_REDIS_REST_TOKEN;
    else process.env.UPSTASH_REDIS_REST_TOKEN = savedToken;
    resetRedisForTests();
    _resetFlagOverridesCache();
  });

  it("says cache when the shared copy answered, and returns the rows it held", async () => {
    configureShared();
    vi.stubGlobal("fetch", async () =>
      new Response(JSON.stringify({ result: JSON.stringify([{ flag: "PLATFORM_JOBS_API_PAUSED", enabled: true }]) }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }));

    const sources: FlagReadSource[] = [];
    const map = await loadFlagOverrides(undefined, 1000, (s) => sources.push(s));

    expect(sources).toEqual(["cache"]);
    expect(map.get("PLATFORM_JOBS_API_PAUSED")).toBe(true);
  });

  it("says cache-miss when the shared copy was consulted and did not answer", async () => {
    configureShared();
    vi.stubGlobal("fetch", async () =>
      new Response(JSON.stringify({ result: null }), { status: 200, headers: { "content-type": "application/json" } }));

    const sources: FlagReadSource[] = [];
    await loadFlagOverrides(undefined, 1000, (s) => sources.push(s));

    expect(sources).toEqual(["cache-miss"]);
  });

  it("says cache-miss when the shared copy fails, since that still falls through to the database", async () => {
    configureShared();
    vi.stubGlobal("fetch", async () => {
      throw new Error("network");
    });

    const sources: FlagReadSource[] = [];
    await loadFlagOverrides(undefined, 1000, (s) => sources.push(s));

    expect(sources).toEqual(["cache-miss"]);
  });

  it("says db when no shared backend is configured", async () => {
    unconfigureShared();

    const sources: FlagReadSource[] = [];
    await loadFlagOverrides(undefined, 1000, (s) => sources.push(s));

    expect(sources).toEqual(["db"]);
  });

  it("says db for a caller that brings its own client, which reads the table directly", async () => {
    const client = { from: () => ({ select: async () => ({ data: [], error: null }) }) };

    const sources: FlagReadSource[] = [];
    await loadFlagOverrides(client, 1000, (s) => sources.push(s));

    expect(sources).toEqual(["db"]);
  });

  it("says cache for a read the per-isolate cache already answered", async () => {
    unconfigureShared();
    const first: FlagReadSource[] = [];
    const second: FlagReadSource[] = [];
    await loadFlagOverrides(undefined, 1000, (s) => first.push(s));
    await loadFlagOverrides(undefined, 1000 + 1000, (s) => second.push(s));

    expect(first).toEqual(["db"]);
    expect(second).toEqual(["cache"]);
  });

  it("tells a request that joined another request's read what that read did", async () => {
    configureShared();
    vi.stubGlobal("fetch", async () => {
      await new Promise((r) => setTimeout(r, 20));
      return new Response(JSON.stringify({ result: null }), { status: 200, headers: { "content-type": "application/json" } });
    });

    const leader: FlagReadSource[] = [];
    const joiner: FlagReadSource[] = [];
    await Promise.all([
      loadFlagOverrides(undefined, 1000, (s) => leader.push(s)),
      loadFlagOverrides(undefined, 1000, (s) => joiner.push(s)),
    ]);

    expect(leader).toEqual(["cache-miss"]);
    expect(joiner).toEqual(["cache-miss"]);
  });

  it("reaches the switch through runtimeFlagOn without changing its answer", async () => {
    configureShared();
    vi.stubGlobal("fetch", async () =>
      new Response(JSON.stringify({ result: JSON.stringify([{ flag: "PLATFORM_JOBS_API_PAUSED", enabled: true }]) }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }));

    const sources: FlagReadSource[] = [];
    const paused = await runtimeFlagOn("PLATFORM_JOBS_API_PAUSED", { envOn: false, onSource: (s) => sources.push(s) });

    expect(paused).toBe(true);
    expect(sources).toEqual(["cache"]);
  });

  it("answers the same without a callback, so nothing that ignores the label is affected", async () => {
    unconfigureShared();
    const map = await loadFlagOverrides(undefined, 1000);
    expect(map.size).toBe(0);
  });
});
