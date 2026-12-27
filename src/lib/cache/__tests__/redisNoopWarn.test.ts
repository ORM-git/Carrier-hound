import { describe, it, expect, afterEach, vi } from "vitest";
import { getRedis, resetRedisForTests, _resetRedisNoopWarningForTests } from "../redis";

/**
 * The Noop fallback has to stay silent in behaviour (a missing cache must never break a request) but must not stay
 * silent in the logs: measured live 17 Dec, the shared cache was off in production and nothing said so, which cost a
 * day of measuring a cache that was not there. One line per process, naming both variables.
 */
describe("getRedis without a shared backend", () => {
  const savedUrl = process.env.UPSTASH_REDIS_REST_URL;
  const savedToken = process.env.UPSTASH_REDIS_REST_TOKEN;

  afterEach(() => {
    vi.restoreAllMocks();
    if (savedUrl === undefined) delete process.env.UPSTASH_REDIS_REST_URL;
    else process.env.UPSTASH_REDIS_REST_URL = savedUrl;
    if (savedToken === undefined) delete process.env.UPSTASH_REDIS_REST_TOKEN;
    else process.env.UPSTASH_REDIS_REST_TOKEN = savedToken;
    resetRedisForTests();
    _resetRedisNoopWarningForTests();
  });

  it("warns once per process when the env is absent, and says which variables are missing", () => {
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;
    resetRedisForTests();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const first = getRedis();
    const second = getRedis();
    const third = getRedis();

    // Still a Noop, still no throw: the diagnostic must not change behaviour.
    expect(first.isEnabled()).toBe(false);
    expect(second.isEnabled()).toBe(false);
    expect(third.isEnabled()).toBe(false);
    expect(warn).toHaveBeenCalledTimes(1);
    const line = String(warn.mock.calls[0][0]);
    expect(line).toContain("UPSTASH_REDIS_REST_URL");
    expect(line).toContain("UPSTASH_REDIS_REST_TOKEN");
    expect(line).toContain("OFF");
  });

  it("does not warn when both variables are set", () => {
    process.env.UPSTASH_REDIS_REST_URL = "https://example.upstash.io";
    process.env.UPSTASH_REDIS_REST_TOKEN = "tok";
    resetRedisForTests();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const redis = getRedis();

    expect(redis.isEnabled()).toBe(true);
    expect(warn).not.toHaveBeenCalled();
  });

  it("warns again in a fresh process state, so a restarted instance still reports it", () => {
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;
    resetRedisForTests();
    _resetRedisNoopWarningForTests();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    getRedis();
    // A new process starts with the flag clear; the helper stands in for that.
    _resetRedisNoopWarningForTests();
    getRedis();

    expect(warn).toHaveBeenCalledTimes(2);
  });
});
