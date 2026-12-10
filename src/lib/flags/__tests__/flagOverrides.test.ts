import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  RUNTIME_FLAGS,
  RUNTIME_FLAG_NAMES,
  _resetFlagOverridesCache,
  cleanReason,
  isRuntimeFlag,
  loadFlagOverrides,
  resolveFlag,
  runtimeFlagOn,
  validateOverride,
} from "../flagOverrides";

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
