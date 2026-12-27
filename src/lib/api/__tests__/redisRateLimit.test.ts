import { describe, it, expect, vi } from "vitest";
import {
  checkRedisRateLimit,
  REDIS_RATE_LIMIT_BUDGET_MS,
  REDIS_RATE_LIMIT_SCRIPT,
} from "../redisRateLimit";
import type { RedisAdapter } from "@/lib/cache/redis";

type ScriptFn = (script: string, keys: string[], args: Array<string | number>) => Promise<unknown>;

function store(scriptImpl: ScriptFn, enabled = true): Pick<RedisAdapter, "runScript" | "isEnabled"> {
  return { runScript: vi.fn(scriptImpl), isEnabled: () => enabled };
}

const base = { key: "rl:demo-session:ip:1.2.3.4", maxRequests: 60, windowSeconds: 3600 };

describe("checkRedisRateLimit", () => {
  // First, because it is the failure that would be silent: a counter with no expiry blocks that IP for ever and
  // nothing anywhere reports it.
  it("sets the TTL in the same atomic call as the increment", async () => {
    const scriptImpl = vi.fn(async () => [1, 3600]);
    const result = await checkRedisRateLimit({ ...base, adapter: store(scriptImpl) });

    expect(result?.allowed).toBe(true);
    expect(scriptImpl).toHaveBeenCalledTimes(1);
    const [script, keys, args] = scriptImpl.mock.calls[0] as unknown as [string, string[], Array<string | number>];
    expect(script).toBe(REDIS_RATE_LIMIT_SCRIPT);
    expect(script).toContain("INCR");
    expect(script).toContain("EXPIRE");
    expect(keys).toEqual([base.key]);
    expect(args).toEqual([base.windowSeconds]);
  });

  it("allows a count inside the limit and publishes no wait", async () => {
    const result = await checkRedisRateLimit({ ...base, adapter: store(async () => [60, 900]) });
    expect(result).toEqual({ allowed: true, retryAfter: 0, currentCount: 60, source: "redis" });
  });

  it("refuses past the limit and carries the window that is left", async () => {
    const result = await checkRedisRateLimit({ ...base, adapter: store(async () => [61, 1234]) });
    expect(result).toEqual({ allowed: false, retryAfter: 1234, currentCount: 61, source: "redis" });
  });

  it("never publishes a zero wait on a refusal, even when the reply has no usable window", async () => {
    const result = await checkRedisRateLimit({ ...base, adapter: store(async () => [61, -1]) });
    expect(result?.allowed).toBe(false);
    expect(result?.retryAfter).toBe(base.windowSeconds);
  });

  it("answers null when the adapter is not configured, so the caller keeps its own limiter", async () => {
    const scriptImpl = vi.fn(async () => [1, 3600]);
    const result = await checkRedisRateLimit({ ...base, adapter: store(scriptImpl, false) });
    expect(result).toBeNull();
    expect(scriptImpl).not.toHaveBeenCalled();
  });

  it("answers null on a failed call rather than throwing into the route", async () => {
    const result = await checkRedisRateLimit({
      ...base,
      adapter: store(async () => {
        throw new Error("redis HTTP 500");
      }),
    });
    expect(result).toBeNull();
  });

  it("answers null on a reply it cannot read", async () => {
    for (const reply of ["OK", [], [0, 10], ["many", 10], [3, "later"], null]) {
      const result = await checkRedisRateLimit({ ...base, adapter: store(async () => reply) });
      expect(result).toBeNull();
    }
  });

  it("gives up inside its budget when the store never answers", async () => {
    const started = Date.now();
    const result = await checkRedisRateLimit({
      ...base,
      adapter: store(() => new Promise(() => {})),
      budgetMs: 20,
    });
    expect(result).toBeNull();
    expect(Date.now() - started).toBeLessThan(REDIS_RATE_LIMIT_BUDGET_MS);
  });
});
