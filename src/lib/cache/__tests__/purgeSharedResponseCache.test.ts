import { describe, expect, it, vi } from "vitest";
import { purgeSharedResponseCache } from "../sharedResponseCache";
import { getRedis, resetRedisForTests } from "../redis";

function fakeAdapter(pages: Array<{ cursor: string; keys: string[] }>, opts: { enabled?: boolean; failScan?: boolean } = {}) {
  const calls = { scanned: [] as string[], deleted: [] as string[][] };
  return {
    calls,
    adapter: {
      isEnabled: () => opts.enabled !== false,
      get: async () => null,
      set: async () => true,
      del: async () => true,
      incr: async () => 1,
      scan: async (pattern: string, cursor = "0") => {
        calls.scanned.push(`${pattern}@${cursor}`);
        if (opts.failScan) throw new Error("redis down");
        return pages.shift() ?? { cursor: "0", keys: [] };
      },
      delMany: async (keys: string[]) => { calls.deleted.push(keys); return keys.length; },
    },
  };
}

describe("purgeSharedResponseCache", () => {
  it("walks every page and deletes what it finds", async () => {
    const { adapter, calls } = fakeAdapter([
      { cursor: "17", keys: ["cc:v1:resp:a", "cc:v1:resp:b"] },
      { cursor: "0", keys: ["cc:v1:resp:c"] },
    ]);
    const out = await purgeSharedResponseCache(adapter as any);
    expect(out).toEqual({ deleted: 3, scanned: 3, complete: true });
    expect(calls.deleted).toEqual([["cc:v1:resp:a", "cc:v1:resp:b"], ["cc:v1:resp:c"]]);
    expect(calls.scanned[0]).toBe("cc:v1:resp:*@0");
    expect(calls.scanned[1]).toBe("cc:v1:resp:*@17");
  });

  it("reports an empty cache as complete rather than as a failure", async () => {
    const { adapter } = fakeAdapter([{ cursor: "0", keys: [] }]);
    expect(await purgeSharedResponseCache(adapter as any)).toEqual({ deleted: 0, scanned: 0, complete: true });
  });

  it("says it did not complete when the adapter is disabled", async () => {
    const { adapter } = fakeAdapter([], { enabled: false });
    expect(await purgeSharedResponseCache(adapter as any)).toEqual({ deleted: 0, scanned: 0, complete: false });
  });

  it("stops at maxKeys instead of scanning an unbounded keyspace", async () => {
    const pages = Array.from({ length: 10 }, (_, i) => ({ cursor: String(i + 1), keys: [`cc:v1:resp:${i}`, `cc:v1:resp:${i}b`] }));
    const { adapter } = fakeAdapter(pages);
    const out = await purgeSharedResponseCache(adapter as any, { maxKeys: 4, pageSize: 2 });
    expect(out.complete).toBe(false);
    expect(out.deleted).toBe(4);
  });

  it("lets the caller narrow the pattern", async () => {
    const { adapter, calls } = fakeAdapter([{ cursor: "0", keys: [] }]);
    await purgeSharedResponseCache(adapter as any, { pattern: "cc:v1:resp:/api/jobs/recommended*" });
    expect(calls.scanned[0]).toContain("cc:v1:resp:/api/jobs/recommended*");
  });
});

describe("redis adapter scan and delMany", () => {
  it("returns the end of the scan when Upstash answers with something other than a page", async () => {
    resetRedisForTests();
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ result: null }), { status: 200 }));
    const redis = getRedis({ url: "https://r.test", token: "t", fetchImpl: fetchImpl as any });
    expect(await redis.scan("cc:v1:*")).toEqual({ cursor: "0", keys: [] });
  });

  it("parses a SCAN page and sends the pattern and count", async () => {
    resetRedisForTests();
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ result: ["9", ["a", "b"]] }), { status: 200 }));
    const redis = getRedis({ url: "https://r.test", token: "t", fetchImpl: fetchImpl as any });
    expect(await redis.scan("cc:v1:resp:*", "0", 50)).toEqual({ cursor: "9", keys: ["a", "b"] });
    const url = String((fetchImpl.mock.calls[0] as any)[0]);
    expect(url).toContain("SCAN/0/MATCH/cc%3Av1%3Aresp%3A*/COUNT/50");
  });

  it("deletes several keys in one call and returns the count", async () => {
    resetRedisForTests();
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ result: 2 }), { status: 200 }));
    const redis = getRedis({ url: "https://r.test", token: "t", fetchImpl: fetchImpl as any });
    expect(await redis.delMany(["a", "b"])).toBe(2);
    expect(await redis.delMany([])).toBe(0);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("answers zero rather than throwing when the network fails", async () => {
    resetRedisForTests();
    const fetchImpl = vi.fn(async () => { throw new Error("offline"); });
    const redis = getRedis({ url: "https://r.test", token: "t", fetchImpl: fetchImpl as any });
    expect(await redis.delMany(["a"])).toBe(0);
    expect(await redis.scan("cc:v1:*")).toEqual({ cursor: "0", keys: [] });
  });
});
