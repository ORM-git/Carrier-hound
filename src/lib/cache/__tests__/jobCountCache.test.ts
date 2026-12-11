import { describe, expect, it } from "vitest";
import {
  COUNT_FRESH_SECONDS,
  COUNT_STALE_SECONDS,
  claimCountCompute,
  countSignature,
  readJobCount,
  recordCountMiss,
  readWarmSignatures,
  writeJobCount,
} from "../jobCountCache";
import type { RedisAdapter } from "../redis";

function fakeRedis(initial: Record<string, string> = {}) {
  const store = new Map<string, string>(Object.entries(initial));
  const ttls = new Map<string, number | undefined>();
  const adapter: RedisAdapter = {
    async get(k) {
      return store.has(k) ? (store.get(k) as string) : null;
    },
    async set(k, v, opts) {
      store.set(k, v);
      ttls.set(k, opts?.exSeconds);
      return true;
    },
    async del(k) {
      return store.delete(k);
    },
    async incr(k) {
      const next = Number(store.get(k) ?? 0) + 1;
      store.set(k, String(next));
      return next;
    },
    isEnabled() {
      return true;
    },
  };
  return { adapter, store, ttls };
}

describe("count signature", () => {
  it("does not depend on the order the params were built in", () => {
    expect(countSignature({ city: "London", country: "GB" })).toBe(countSignature({ country: "GB", city: "London" }));
  });

  it("separates different cities", () => {
    expect(countSignature({ city: "London" })).not.toBe(countSignature({ city: "Bangalore" }));
  });

  it("is a fixed-length key part with no characters a Redis key dislikes", () => {
    const sig = countSignature({ city: "São Paulo", category: "ai" });
    expect(sig).toMatch(/^c[0-9a-f]{8}$/);
  });

  it("drops falsy flags so an unset filter and an explicit false are the same filter set", () => {
    expect(countSignature({ city: "London", remote: false })).toBe(countSignature({ city: "London" }));
  });
});

describe("readJobCount", () => {
  const now = 1_765_000_000_000;

  it("returns a fresh entry as fresh", async () => {
    const { adapter } = fakeRedis();
    const sig = countSignature({ city: "London" });
    await writeJobCount(sig, 4318, { city: "London" }, now, adapter);
    const read = await readJobCount(sig, now + 5_000, adapter);
    expect(read.entry?.n).toBe(4318);
    expect(read.fresh).toBe(true);
    expect(read.ageSeconds).toBe(5);
  });

  it("returns an entry past fresh but inside the stale window as not fresh", async () => {
    const { adapter } = fakeRedis();
    const sig = countSignature({ city: "London" });
    await writeJobCount(sig, 4318, { city: "London" }, now, adapter);
    const read = await readJobCount(sig, now + (COUNT_FRESH_SECONDS + 1) * 1000, adapter);
    expect(read.entry?.n).toBe(4318);
    expect(read.fresh).toBe(false);
  });

  it("refuses to serve an entry older than the stale window", async () => {
    const { adapter } = fakeRedis();
    const sig = countSignature({ city: "London" });
    await writeJobCount(sig, 4318, { city: "London" }, now, adapter);
    const read = await readJobCount(sig, now + (COUNT_STALE_SECONDS + 1) * 1000, adapter);
    expect(read.entry).toBeNull();
  });

  it("treats a corrupt value as a miss rather than a number", async () => {
    const sig = countSignature({ city: "London" });
    const { adapter } = fakeRedis({ [`cc:v1:jobcount:${sig}`]: '{"n":"many","computedAt":1}' });
    const read = await readJobCount(sig, now, adapter);
    expect(read.entry).toBeNull();
  });

  it("never writes a count it would not trust, and a bad count cannot overwrite a good one", async () => {
    const { adapter, store } = fakeRedis();
    const sig = countSignature({ city: "London" });
    await writeJobCount(sig, 4318, { city: "London" }, now, adapter);
    const before = store.get(`cc:v1:jobcount:${sig}`);
    expect(await writeJobCount(sig, Number.NaN, { city: "London" }, now, adapter)).toBe(false);
    expect(await writeJobCount(sig, -1, { city: "London" }, now, adapter)).toBe(false);
    expect(store.get(`cc:v1:jobcount:${sig}`)).toBe(before);
  });

  it("keeps the store TTL, not the fresh window", async () => {
    const { adapter, ttls } = fakeRedis();
    const sig = countSignature({ city: "London" });
    await writeJobCount(sig, 4318, { city: "London" }, now, adapter);
    expect(ttls.get(`cc:v1:jobcount:${sig}`)).toBeGreaterThan(COUNT_STALE_SECONDS);
  });
});

describe("compute guard", () => {
  it("lets exactly one caller compute", async () => {
    const { adapter } = fakeRedis();
    const sig = countSignature({ city: "London" });
    expect(await claimCountCompute(sig, adapter)).toBe(true);
    expect(await claimCountCompute(sig, adapter)).toBe(false);
    expect(await claimCountCompute(sig, adapter)).toBe(false);
  });

  it("does not block the computation when the guard cannot be taken", async () => {
    const broken: RedisAdapter = {
      async get() { return null; },
      async set() { return false; },
      async del() { return false; },
      async incr() { return null; },
      isEnabled() { return false; },
    };
    expect(await claimCountCompute("c00000000", broken)).toBe(true);
  });
});

describe("miss log and warm list", () => {
  it("records a miss and returns it as a warm target", async () => {
    const { adapter } = fakeRedis();
    const sig = countSignature({ city: "London" });
    await recordCountMiss(sig, { city: "London" }, adapter);
    const warm = await readWarmSignatures(10, adapter);
    expect(warm).toEqual([{ sig, params: { city: "London" } }]);
  });

  it("orders warm targets by how often they were asked for", async () => {
    const { adapter } = fakeRedis();
    const london = countSignature({ city: "London" });
    const bangalore = countSignature({ city: "Bangalore" });
    await recordCountMiss(london, { city: "London" }, adapter);
    await recordCountMiss(bangalore, { city: "Bangalore" }, adapter);
    await recordCountMiss(bangalore, { city: "Bangalore" }, adapter);
    const warm = await readWarmSignatures(10, adapter);
    expect(warm[0].sig).toBe(bangalore);
    expect(warm[1].sig).toBe(london);
  });

  it("returns nothing rather than throwing when the registry is unreadable", async () => {
    const { adapter } = fakeRedis({ "cc:v1:jobcount:registry": "not json" });
    expect(await readWarmSignatures(10, adapter)).toEqual([]);
  });
});
