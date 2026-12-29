import { describe, it, expect, afterEach, vi } from "vitest";
import {
  FLAG_OVERRIDES_CACHE_MS,
  FLAG_OVERRIDES_REDIS_KEY,
  FLAG_OVERRIDES_REDIS_TTL_S,
  _resetFlagOverridesCache,
  invalidateFlagOverridesShared,
} from "../flagOverrides";
import { resetRedisForTests } from "@/lib/cache/redis";

/**
 * The shared flag copy exists for one reason: keep a COLD isolate off the database for a value that changes almost
 * never. Staleness is bounded by the per-isolate cache, which is unchanged, so the shared TTL has to be the longer of
 * the two and every admin write has to delete it. The last two cases pin the failure direction: a delete that did not
 * land is reported, because for a PAUSE the stale copy is the unsafe direction.
 */
describe("flag overrides, shared copy", () => {
  const savedUrl = process.env.UPSTASH_REDIS_REST_URL;
  const savedToken = process.env.UPSTASH_REDIS_REST_TOKEN;

  afterEach(() => {
    vi.unstubAllGlobals();
    if (savedUrl === undefined) delete process.env.UPSTASH_REDIS_REST_URL;
    else process.env.UPSTASH_REDIS_REST_URL = savedUrl;
    if (savedToken === undefined) delete process.env.UPSTASH_REDIS_REST_TOKEN;
    else process.env.UPSTASH_REDIS_REST_TOKEN = savedToken;
    resetRedisForTests();
    _resetFlagOverridesCache();
  });

  it("keeps the shared copy longer than the per-isolate cache", () => {
    expect(FLAG_OVERRIDES_CACHE_MS).toBe(30_000);
    expect(FLAG_OVERRIDES_REDIS_TTL_S).toBe(300);
    expect(FLAG_OVERRIDES_REDIS_TTL_S * 1000).toBeGreaterThan(FLAG_OVERRIDES_CACHE_MS);
  });

  it("deletes the shared key on write, so a change cannot be served from a stale copy", async () => {
    process.env.UPSTASH_REDIS_REST_URL = "https://example.upstash.io";
    process.env.UPSTASH_REDIS_REST_TOKEN = "tok";
    resetRedisForTests();
    const calls: { url: string; body: string }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: any) => {
      calls.push({ url: String(url), body: String(init?.body ?? "") });
      return new Response(JSON.stringify({ result: 1 }), { status: 200, headers: { "content-type": "application/json" } });
    });

    const out = await invalidateFlagOverridesShared();

    expect(out).toEqual({ ok: true, enabled: true });
    expect(calls).toHaveLength(1);
    // The command travels in the BODY since 29 Dec 2026, so the key arrives raw and nothing percent-encodes it.
    expect(JSON.parse(calls[0].body)).toEqual(["DEL", FLAG_OVERRIDES_REDIS_KEY]);
    expect(calls[0].body).not.toContain("%3A");
    // And the path carries the host and nothing else, so no part of the key can reach a request line.
    expect(calls[0].url).toBe("https://example.upstash.io/");
  });

  it("reports a failed invalidation instead of assuming it landed", async () => {
    process.env.UPSTASH_REDIS_REST_URL = "https://example.upstash.io";
    process.env.UPSTASH_REDIS_REST_TOKEN = "tok";
    resetRedisForTests();
    vi.stubGlobal("fetch", async () => {
      throw new Error("network");
    });

    const out = await invalidateFlagOverridesShared();

    expect(out).toEqual({ ok: false, enabled: true });
  });

  it("has nothing to invalidate when no shared backend is configured", async () => {
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;
    resetRedisForTests();

    const out = await invalidateFlagOverridesShared();

    expect(out).toEqual({ ok: true, enabled: false });
  });
});
