import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * The prepool cache (23 Dec). These cells pin the four things the route depends on: a value written is read back, a
 * stale version is dropped rather than served, every failure is a miss, and invalidation removes both keys.
 *
 * The TTLs are asserted as numbers, not as behaviour: 45 seconds on entitlement is a product decision (a downgrade
 * must be visible inside a minute) and a future edit to 45 minutes has to fail here loudly rather than quietly.
 */
const state = vi.hoisted(() => ({
  store: new Map<string, string>(),
  calls: [] as string[],
  throws: null as null | "get" | "set" | "del",
  enabled: true,
}));

vi.mock("@/lib/cache/redis", () => ({
  getRedis: () => ({
    isEnabled: () => state.enabled,
    get: async (k: string) => {
      state.calls.push(`get ${k}`);
      if (state.throws === "get") throw new Error("redis down");
      return state.store.get(k) ?? null;
    },
    set: async (k: string, v: string, opts?: { exSeconds?: number }) => {
      state.calls.push(`set ${k} ${opts?.exSeconds ?? "-"}`);
      if (state.throws === "set") throw new Error("redis down");
      state.store.set(k, v);
      return true;
    },
    del: async (k: string) => {
      state.calls.push(`del ${k}`);
      if (state.throws === "del") throw new Error("redis down");
      return state.store.delete(k);
    },
    incr: async () => null,
  }),
}));

import {
  readFeedPrepool,
  writeFeedPrepool,
  invalidateFeedPrepool,
  PREPOOL_CACHE_VERSION,
  PREPOOL_ENTITLEMENT_TTL_SECONDS,
  PREPOOL_PROFILE_TTL_SECONDS,
} from "@/lib/jobs/feedPrepoolCache";

beforeEach(() => {
  state.store.clear();
  state.calls = [];
  state.throws = null;
  state.enabled = true;
});

describe("feed prepool cache", () => {
  it("a written value is read back, and the key carries the reader and the version", async () => {
    expect(await readFeedPrepool("entitlement", "u1")).toBeNull();
    expect(await writeFeedPrepool("entitlement", "u1", { isPro: true, planName: "Pro" })).toBe(true);
    expect(await readFeedPrepool("entitlement", "u1")).toEqual({ isPro: true, planName: "Pro" });
    const written = state.calls.find((c) => c.startsWith("set "));
    expect(written).toContain(`cm:prepool:ent:${PREPOOL_CACHE_VERSION}:u1`);
  });

  it("one reader's entry is never another reader's answer", async () => {
    await writeFeedPrepool("entitlement", "u1", { isPro: true });
    expect(await readFeedPrepool("entitlement", "u2")).toBeNull();
    expect(state.calls.some((c) => c === "get cm:prepool:ent:v1:u2")).toBe(true);
  });

  it("the TTLs are the numbers the design names: entitlement shorter than the profile", async () => {
    expect(PREPOOL_ENTITLEMENT_TTL_SECONDS).toBe(45);
    expect(PREPOOL_PROFILE_TTL_SECONDS).toBe(300);
    await writeFeedPrepool("entitlement", "u1", { isPro: false });
    await writeFeedPrepool("profile", "u1", { prefs: null, resumeProfile: null });
    expect(state.calls).toContain("set cm:prepool:ent:v1:u1 45");
    expect(state.calls).toContain("set cm:prepool:profile:v1:u1 300");
  });

  it("an entry written by an older version is dropped, not served", async () => {
    state.store.set("cm:prepool:ent:v1:u1", JSON.stringify({ v: "v0", value: { isPro: true } }));
    expect(await readFeedPrepool("entitlement", "u1")).toBeNull();
    expect(state.calls).toContain("del cm:prepool:ent:v1:u1");
    expect(state.store.has("cm:prepool:ent:v1:u1")).toBe(false);
  });

  it("a throwing adapter is a miss, and it warns once per deployment rather than once per request", async () => {
    state.throws = "get";
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect(await readFeedPrepool("entitlement", "u1")).toBeNull();
    expect(await readFeedPrepool("entitlement", "u1")).toBeNull();
    expect(await readFeedPrepool("entitlement", "u2")).toBeNull();
    // One line for the kind of failure, not one per read: a cache that throws on every request must not log on every
    // request.
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it("a no-op adapter is silent - no Redis configured is not a failure", async () => {
    state.enabled = false;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect(await readFeedPrepool("entitlement", "u1")).toBeNull();
    expect(await writeFeedPrepool("entitlement", "u1", { isPro: true })).toBe(false);
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("invalidation removes both entries, so a plan change shows on the next request", async () => {
    await writeFeedPrepool("entitlement", "u1", { isPro: false });
    await writeFeedPrepool("profile", "u1", { prefs: { roles: [] }, resumeProfile: null });
    expect(await invalidateFeedPrepool("u1")).toBe(true);
    expect(await readFeedPrepool("entitlement", "u1")).toBeNull();
    expect(await readFeedPrepool("profile", "u1")).toBeNull();
  });
});
