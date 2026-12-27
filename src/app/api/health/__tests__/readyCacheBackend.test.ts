import { describe, it, expect, afterEach, vi } from "vitest";
import { resetRedisForTests, _resetRedisNoopWarningForTests } from "@/lib/cache/redis";

/**
 * The cache backend is reported for information only. The shared cache is optional by design, so this field must never
 * move the readiness result: a readiness check that fails because an optional cache is off would take the site out for
 * a dependency nothing requires. The evaluator is stubbed ready here on purpose, so the only thing that can change the
 * status is the cache - which is exactly the mistake this pins.
 */
vi.mock("@/lib/health/readiness", () => ({
  evaluateReadiness: async () => ({ ready: true, checks: { env: "ok", database: "ok" } }),
  parseTimeoutMs: () => 1000,
}));

const { GET } = await import("../ready/route");

describe("/api/health/ready cache backend field", () => {
  const saved = {
    url: process.env.UPSTASH_REDIS_REST_URL,
    token: process.env.UPSTASH_REDIS_REST_TOKEN,
  };

  afterEach(() => {
    vi.restoreAllMocks();
    const restore = (key: string, value: string | undefined) => {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    };
    restore("UPSTASH_REDIS_REST_URL", saved.url);
    restore("UPSTASH_REDIS_REST_TOKEN", saved.token);
    resetRedisForTests();
    _resetRedisNoopWarningForTests();
  });

  it("reports the backend without changing the readiness result", async () => {
    // The route builds a client before evaluating; dummy values are enough because the evaluator is stubbed.
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon";
    vi.spyOn(console, "warn").mockImplementation(() => {});

    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;
    resetRedisForTests();
    const off = await GET(new Request("https://careermonke.com/api/health/ready"));
    const offBody = await off.json();

    process.env.UPSTASH_REDIS_REST_URL = "https://example.upstash.io";
    process.env.UPSTASH_REDIS_REST_TOKEN = "tok";
    resetRedisForTests();
    const on = await GET(new Request("https://careermonke.com/api/health/ready"));
    const onBody = await on.json();

    expect(offBody.cacheBackend).toBe("noop");
    expect(onBody.cacheBackend).toBe("upstash");
    // A ready service stays ready with the cache off: only the new field differs.
    expect(off.status).toBe(200);
    expect(on.status).toBe(200);
    expect(offBody.status).toBe("ready");
    expect(offBody.checks).toEqual(onBody.checks);
  });
});
