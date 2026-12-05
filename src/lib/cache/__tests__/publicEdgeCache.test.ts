import { afterEach, describe, expect, it } from "vitest";
import { PUBLIC_EDGE_CACHE_TTL_SECONDS, publicEdgeCacheEnabled, readPublicPayload, writePublicPayload } from "../publicEdgeCache";

type G = { caches?: unknown };

function installMemCache() {
  const store = new Map<string, string>();
  const ttl = new Map<string, string | null>();
  (globalThis as G).caches = {
    default: {
      async match(req: Request) {
        const v = store.get(req.url);
        return v === undefined ? undefined : new Response(v, { headers: { "Content-Type": "application/json" } });
      },
      async put(req: Request, res: Response) {
        ttl.set(req.url, res.headers.get("Cache-Control"));
        store.set(req.url, await res.text());
      },
    },
  };
  return { store, ttl };
}

afterEach(() => {
  delete (globalThis as G).caches;
  delete process.env.PUBLIC_EDGE_CACHE_DISABLED;
});

describe("publicEdgeCache", () => {
  it("round trips a payload with a bounded TTL, ignoring the query string", async () => {
    const { ttl } = installMemCache();
    expect(await readPublicPayload("https://careermonke.com/api/ticker?a=1", "ticker:v1")).toBeNull();
    await writePublicPayload("https://careermonke.com/api/ticker?a=1", "ticker:v1", [{ company: "X" }]);
    expect(await readPublicPayload("https://careermonke.com/api/ticker", "ticker:v1")).toEqual([{ company: "X" }]);
    expect(Array.from(ttl.values())[0]).toBe(`public, max-age=${PUBLIC_EDGE_CACHE_TTL_SECONDS}, s-maxage=${PUBLIC_EDGE_CACHE_TTL_SECONDS}`);
    expect(PUBLIC_EDGE_CACHE_TTL_SECONDS).toBeLessThanOrEqual(120);
  });
  it("keeps different names apart", async () => {
    installMemCache();
    await writePublicPayload("https://careermonke.com/x", "ticker:v1", [1]);
    expect(await readPublicPayload("https://careermonke.com/x", "stats:public:v1")).toBeNull();
  });
  it("kill switch PUBLIC_EDGE_CACHE_DISABLED=true skips reads and writes", async () => {
    const { store } = installMemCache();
    process.env.PUBLIC_EDGE_CACHE_DISABLED = "true";
    expect(publicEdgeCacheEnabled()).toBe(false);
    await writePublicPayload("https://careermonke.com/x", "ticker:v1", [1]);
    expect(store.size).toBe(0);
    expect(await readPublicPayload("https://careermonke.com/x", "ticker:v1")).toBeNull();
  });
  it("is a no-op without a Cache API", async () => {
    expect(publicEdgeCacheEnabled()).toBe(true);
    await writePublicPayload("https://careermonke.com/x", "ticker:v1", [1]);
    expect(await readPublicPayload("https://careermonke.com/x", "ticker:v1")).toBeNull();
  });
});
