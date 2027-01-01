import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  FLAG_OVERRIDES_REDIS_KEY,
  RUNTIME_FLAGS,
  RUNTIME_FLAG_NAMES,
  _resetFlagOverridesCache,
  cleanReason,
  isRuntimeFlag,
  loadFlagOverrides,
  resolveFlag,
  runtimeFlagKnown,
  runtimeFlagOn,
  validateOverride,
} from "../flagOverrides";

// The shared cache is the managed Redis this codebase already runs. Hoisted so the module under test gets the fake.
const redisMock = vi.hoisted(() => {
  const shared = new Map<string, string>();
  return {
    shared,
    adapter: {
      get: async (key: string) => shared.get(key) ?? null,
      set: async (key: string, value: string) => {
        shared.set(key, value);
        return true;
      },
      del: async (key: string) => shared.delete(key),
      incr: async () => null,
      isEnabled: () => true,
    },
  };
});
vi.mock("@/lib/cache/redis", () => ({ getRedis: () => redisMock.adapter }));

const rows = { data: [] as any[], error: null as any };
const select = vi.fn(async () => rows);
const client = { from: () => ({ select }) };

beforeEach(() => { _resetFlagOverridesCache(); rows.data = []; rows.error = null; select.mockClear(); });

describe("runtime flag allowlist", () => {
  it("covers the five platform switches and nothing else", () => {
    expect(RUNTIME_FLAG_NAMES).toEqual([
      "PLATFORM_JOBS_API_PAUSED",
      "PLATFORM_SIGNUPS_PAUSED",
      "PLATFORM_ONBOARDING_PAUSED",
      "PLATFORM_INGEST_PAUSED",
      "PUBLIC_EDGE_CACHE_DISABLED",
    ]);
    expect(RUNTIME_FLAGS.every((f) => f.description.length > 20)).toBe(true);
    expect(isRuntimeFlag("PLATFORM_SIGNUPS_PAUSED")).toBe(true);
    expect(isRuntimeFlag("NEXT_PUBLIC_BILLING_ENABLED")).toBe(false);
    expect(isRuntimeFlag("not a flag")).toBe(false);
  });

  it("accepts a boolean only, and only for an allowlisted flag", () => {
    expect(validateOverride("PLATFORM_JOBS_API_PAUSED", true)).toBe(true);
    expect(validateOverride("PLATFORM_JOBS_API_PAUSED", false)).toBe(false);
    expect(validateOverride("PLATFORM_JOBS_API_PAUSED", "true")).toBeUndefined();
    expect(validateOverride("NEXT_PUBLIC_BILLING_ENABLED", true)).toBeUndefined();
  });

  it("trims a reason and caps it at 300 characters", () => {
    expect(cleanReason("  supabase   incident  ")).toBe("supabase incident");
    expect(cleanReason("   ")).toBeUndefined();
    expect(cleanReason("x".repeat(301))).toBeUndefined();
    expect(cleanReason(42)).toBeUndefined();
  });
});

describe("loading overrides", () => {
  it("keeps the rows for allowlisted flags and ignores everything else", async () => {
    rows.data = [
      { flag: "PLATFORM_JOBS_API_PAUSED", enabled: true },
      { flag: "PUBLIC_EDGE_CACHE_DISABLED", enabled: false },
      { flag: "SOME_OTHER_FLAG", enabled: true },
      { flag: "PLATFORM_SIGNUPS_PAUSED", enabled: "yes" },
    ];
    const map = await loadFlagOverrides(client, 1000);
    expect(Array.from(map.entries())).toEqual([
      ["PLATFORM_JOBS_API_PAUSED", true],
      ["PUBLIC_EDGE_CACHE_DISABLED", false],
    ]);
  });

  it("reads nothing when the table is missing or the read fails (no override applies)", async () => {
    rows.error = { message: "relation does not exist" };
    expect((await loadFlagOverrides(client, 1000)).size).toBe(0);
    _resetFlagOverridesCache();
    expect((await loadFlagOverrides(null, 1000)).size).toBe(0);
  });

  it("caches for 30s, so a burst of job requests makes one read", async () => {
    rows.data = [{ flag: "PLATFORM_JOBS_API_PAUSED", enabled: true }];
    await loadFlagOverrides(client, 1000);
    await loadFlagOverrides(client, 1000 + 29_000);
    expect(select).toHaveBeenCalledTimes(1);
    await loadFlagOverrides(client, 1000 + 31_000);
    expect(select).toHaveBeenCalledTimes(2);
  });
});

describe("resolveFlag and runtimeFlagOn", () => {
  it("lets a row pause and unpause an allowlisted flag while the environment is false", () => {
    expect(resolveFlag("PLATFORM_JOBS_API_PAUSED", false, new Map([["PLATFORM_JOBS_API_PAUSED", true]]))).toBe(true);
    expect(resolveFlag("PLATFORM_JOBS_API_PAUSED", false, new Map([["PLATFORM_JOBS_API_PAUSED", false]]))).toBe(false);
    expect(resolveFlag("PLATFORM_JOBS_API_PAUSED", false, new Map())).toBe(false);
  });

  it("treats the environment as a one-way ceiling: no row can cancel an environment kill switch", () => {
    expect(resolveFlag("PLATFORM_SIGNUPS_PAUSED", true, new Map([["PLATFORM_SIGNUPS_PAUSED", false]]))).toBe(true);
    expect(resolveFlag("PLATFORM_SIGNUPS_PAUSED", true, new Map([["PLATFORM_SIGNUPS_PAUSED", true]]))).toBe(true);
    expect(resolveFlag("PLATFORM_SIGNUPS_PAUSED", true, new Map())).toBe(true);
  });

  it("never applies a row to a flag outside the allowlist", () => {
    expect(resolveFlag("NEXT_PUBLIC_BILLING_ENABLED", true, new Map([["NEXT_PUBLIC_BILLING_ENABLED", false]]))).toBe(true);
    expect(resolveFlag("NEXT_PUBLIC_BILLING_ENABLED", false, new Map([["NEXT_PUBLIC_BILLING_ENABLED", true]]))).toBe(false);
  });

  it("answers with the environment value when there is no row", async () => {
    expect(await runtimeFlagOn("PLATFORM_SIGNUPS_PAUSED", { client, envOn: false, now: 1000 })).toBe(false);
    expect(await runtimeFlagOn("PLATFORM_SIGNUPS_PAUSED", { client, envOn: true, now: 1000 })).toBe(true);
  });

  it("applies an admin override when the environment is false", async () => {
    rows.data = [{ flag: "PLATFORM_SIGNUPS_PAUSED", enabled: true }];
    expect(await runtimeFlagOn("PLATFORM_SIGNUPS_PAUSED", { client, envOn: false, now: 1000 })).toBe(true);
  });

  it("does not let a row cancel an environment kill switch", async () => {
    rows.data = [{ flag: "PLATFORM_SIGNUPS_PAUSED", enabled: false }];
    expect(await runtimeFlagOn("PLATFORM_SIGNUPS_PAUSED", { client, envOn: true, now: 1000 })).toBe(true);
  });

  it("never reads the table for a flag outside the allowlist", async () => {
    expect(await runtimeFlagOn("NEXT_PUBLIC_BILLING_ENABLED", { client, envOn: true, now: 1000 })).toBe(true);
    expect(select).not.toHaveBeenCalled();
  });
});

describe("the read that gates every job request", () => {
  const shared = redisMock.shared;

  beforeEach(() => {
    shared.clear();
    _resetFlagOverridesCache();
  });

  it("a cold isolate with a warm shared entry still reads the paused row", async () => {
    // The deployment read the rows 10s ago; this isolate has read nothing at all.
    shared.set(FLAG_OVERRIDES_REDIS_KEY, JSON.stringify([{ flag: "PLATFORM_JOBS_API_PAUSED", enabled: true }]));
    expect(await runtimeFlagOn("PLATFORM_JOBS_API_PAUSED")).toBe(true);
    // And an unrelated flag is still off, from the same rows.
    expect(await runtimeFlagOn("PLATFORM_SIGNUPS_PAUSED")).toBe(false);
  });

  it("a shared entry that says the switch is off does not invent a pause", async () => {
    shared.set(FLAG_OVERRIDES_REDIS_KEY, JSON.stringify([{ flag: "PLATFORM_JOBS_API_PAUSED", enabled: false }]));
    expect(await runtimeFlagOn("PLATFORM_JOBS_API_PAUSED")).toBe(false);
  });

  it("a malformed shared entry is a miss, not an answer", async () => {
    shared.set(FLAG_OVERRIDES_REDIS_KEY, "not json at all");
    expect(await runtimeFlagOn("PLATFORM_JOBS_API_PAUSED")).toBe(false);
  });

  it("fills the shared cache after a database read, under its own key", async () => {
    rows.data = [{ flag: "PLATFORM_JOBS_API_PAUSED", enabled: true }];
    await loadFlagOverrides(client, 1000);
    expect(JSON.parse(shared.get(FLAG_OVERRIDES_REDIS_KEY)!)).toEqual([{ flag: "PLATFORM_JOBS_API_PAUSED", enabled: true }]);
    _resetFlagOverridesCache();
    // The next isolate reads the same rows from the shared cache without touching the database.
    const calls = select.mock.calls.length;
    expect(await runtimeFlagOn("PLATFORM_JOBS_API_PAUSED")).toBe(true);
    expect(select.mock.calls.length).toBe(calls);
  });

  it("a runtime whose shared cache holds nothing reads straight through and never throws", async () => {
    shared.clear();
    expect(await runtimeFlagOn("PLATFORM_JOBS_API_PAUSED")).toBe(false);
  });

  it("concurrent cold callers in one isolate share a single read", async () => {
    const [a, b] = await Promise.all([loadFlagOverrides(), loadFlagOverrides()]);
    expect(a).toBe(b);
  });
});

describe("what an isolate knows without a read", () => {
  const FLAG = "PLATFORM_JOBS_API_PAUSED";

  it("is nothing before the first read, the row's value for 30s after it, and nothing again once that is stale", async () => {
    expect(runtimeFlagKnown(FLAG, 1_000)).toBeNull();
    rows.data = [{ flag: FLAG, enabled: true }];
    await loadFlagOverrides(client, 1_000);
    expect(runtimeFlagKnown(FLAG, 1_001)).toBe(true);
    expect(runtimeFlagKnown(FLAG, 30_999)).toBe(true);
    expect(runtimeFlagKnown(FLAG, 31_000)).toBeNull();
    expect(select).toHaveBeenCalledTimes(1);
  });

  it("is on straight away when the environment says so", () => {
    vi.stubEnv(FLAG, "true");
    try {
      expect(runtimeFlagKnown(FLAG)).toBe(true);
    } finally {
      vi.unstubAllEnvs();
    }
    expect(select).not.toHaveBeenCalled();
  });
});
