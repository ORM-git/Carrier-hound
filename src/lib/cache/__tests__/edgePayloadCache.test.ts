import { readFileSync } from "fs";
import { describe, expect, it } from "vitest";
import { edgeCacheKey, readEdgePayload, writeEdgePayload, type EdgeCacheLike } from "../edgePayloadCache";

function memCache(): EdgeCacheLike & { store: Map<string, string>; headers: Map<string, string | null> } {
  const store = new Map<string, string>();
  const headers = new Map<string, string | null>();
  return {
    store,
    headers,
    async match(req) {
      const v = store.get(req.url);
      return v === undefined ? undefined : new Response(v, { headers: { "Content-Type": "application/json" } });
    },
    async put(req, res) {
      headers.set(req.url, res.headers.get("Cache-Control"));
      store.set(req.url, await res.text());
    },
  };
}

describe("edgePayloadCache", () => {
  const key = edgeCacheKey("https://careermonke.com/api/radar?x=1", "radar:aggregate:v1");
  it("keys on origin + name only, so query strings never fork the entry", () => {
    expect(key.url).toBe("https://careermonke.com/__edge-cache/radar%3Aaggregate%3Av1");
    expect(key.method).toBe("GET");
  });
  it("round trips a payload and stores a bounded TTL", async () => {
    const c = memCache();
    expect(await readEdgePayload(key, c)).toBeNull();
    expect(await writeEdgePayload(key, { header: { totalActive: 5 } }, 300, c)).toBe(true);
    expect(await readEdgePayload(key, c)).toEqual({ header: { totalActive: 5 } });
    expect(c.headers.get(key.url)).toBe("public, max-age=300, s-maxage=300");
  });
  it("is a no-op without a Cache API (Node, tests, static export)", async () => {
    expect(await readEdgePayload(key, null)).toBeNull();
    expect(await writeEdgePayload(key, { a: 1 }, 300, null)).toBe(false);
  });
  it("swallows cache read and write failures so the caller just computes", async () => {
    const bad: EdgeCacheLike = { match: async () => { throw new Error("boom"); }, put: async () => { throw new Error("boom"); } };
    expect(await readEdgePayload(key, bad)).toBeNull();
    expect(await writeEdgePayload(key, { a: 1 }, 300, bad)).toBe(false);
    const garbage: EdgeCacheLike = { match: async () => new Response("not json"), put: async () => {} };
    expect(await readEdgePayload(key, garbage)).toBeNull();
  });
});

describe("radar route wiring", () => {
  const src = readFileSync("src/app/api/radar/route.ts", "utf8");
  it("reads the edge cache before creating a client, and writes it only after the stored snapshot was read", () => {
    expect(src.indexOf("readEdgePayload")).toBeGreaterThan(-1);
    expect(src.indexOf("readEdgePayload")).toBeLessThan(src.indexOf("createClient(supabaseUrl"));
    expect(src.lastIndexOf("writeEdgePayload(edgeKey")).toBeGreaterThan(src.indexOf("readRadarCacheRow(supabase)"));
  });
  it("serves the last good in-isolate snapshot instead of a 500 when the row read throws", () => {
    expect(src).toContain("'X-Cache': 'STALE'");
    expect(src.indexOf("'X-Cache': 'STALE'")).toBeLessThan(src.indexOf("status: 500", src.indexOf("Radar Snapshot Read Error")));
  });
  it("never rebuilds on a request path: a missing row is a 503", () => {
    expect(src).not.toContain("buildRadarPayload");
    expect(src).toContain("has not been built yet");
  });
  it("keeps the pinned public cache header", () => {
    expect(src).toContain("'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=600'");
  });
});
