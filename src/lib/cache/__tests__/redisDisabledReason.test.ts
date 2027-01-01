import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * One header desc used to cover four different states: no URL, no token, neither, and "the URL is there and the token is
 * not". When the signed-in rows cache went dead, "store-refused-adapter-noop" was the only thing any surface said and
 * narrowing it took an hour. The adapter now names the variable it is missing.
 */
const URL_KEY = "UPSTASH_REDIS_REST_URL";
const TOKEN_KEY = "UPSTASH_REDIS_REST_TOKEN";

describe("the disabled Redis adapter names what it is missing", () => {
  const saved: Record<string, string | undefined> = {};

  beforeEach(async () => {
    saved[URL_KEY] = process.env[URL_KEY];
    saved[TOKEN_KEY] = process.env[TOKEN_KEY];
    delete process.env[URL_KEY];
    delete process.env[TOKEN_KEY];
    const mod = await import("../redis");
    mod.resetRedisForTests();
    mod._resetRedisDisabledReasonForTests();
    mod._resetRedisNoopWarningForTests();
  });

  afterEach(async () => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    const mod = await import("../redis");
    mod.resetRedisForTests();
    mod._resetRedisDisabledReasonForTests();
  });

  it("says neither variable is set when neither is", async () => {
    const { getRedis, peekRedisDisabledReason } = await import("../redis");
    const adapter = getRedis();
    expect(adapter.isEnabled()).toBe(false);
    expect(peekRedisDisabledReason()).toBe("missing-UPSTASH_REDIS_REST_URL-and-TOKEN");
  });

  it("names the token when the URL is set and the token is not", async () => {
    process.env[URL_KEY] = "https://example.upstash.io";
    const { getRedis, peekRedisDisabledReason } = await import("../redis");
    expect(getRedis().isEnabled()).toBe(false);
    expect(peekRedisDisabledReason()).toBe("missing-UPSTASH_REDIS_REST_TOKEN");
  });

  it("names the URL when the token is set and the URL is not", async () => {
    process.env[TOKEN_KEY] = "fixture-token";
    const { getRedis, peekRedisDisabledReason } = await import("../redis");
    expect(getRedis().isEnabled()).toBe(false);
    expect(peekRedisDisabledReason()).toBe("missing-UPSTASH_REDIS_REST_URL");
  });

  it("clears the reason once both are present", async () => {
    process.env[URL_KEY] = "https://example.upstash.io";
    process.env[TOKEN_KEY] = "fixture-token";
    const { getRedis, peekRedisDisabledReason } = await import("../redis");
    expect(getRedis().isEnabled()).toBe(true);
    expect(peekRedisDisabledReason()).toBeNull();
  });
});
