/**
 * Optional shared edge cache for small JSON payloads built by expensive aggregations (used by /api/radar).
 *
 * The per-isolate memory cache does not help on Cloudflare: isolates are short lived and numerous, so an
 * unauthenticated route that reads ~78k rows can be re-built by every cold isolate. This adds the Workers
 * Cache API (`caches.default`) as a shared second layer. It is strictly best effort:
 * - when the Cache API is absent (Node, tests, static export) every call is a no-op / miss;
 * - any read or write error is swallowed, the caller then computes as before;
 * - only the payload JSON is stored, never headers or per-request data, and the caller rebuilds its own response.
 */
export interface EdgeCacheLike {
  match(req: Request): Promise<Response | undefined>;
  put(req: Request, res: Response): Promise<void>;
}

function defaultCache(): EdgeCacheLike | null {
  try {
    const c = (globalThis as { caches?: { default?: EdgeCacheLike } }).caches?.default;
    return c && typeof c.match === "function" && typeof c.put === "function" ? c : null;
  } catch {
    return null;
  }
}

/** A synthetic same-host GET key; the path is never routed, it only names the cache entry. */
export function edgeCacheKey(reqUrl: string, name: string): Request {
  const u = new URL(reqUrl);
  return new Request(`${u.origin}/__edge-cache/${encodeURIComponent(name)}`, { method: "GET" });
}

export async function readEdgePayload<T>(key: Request, cache: EdgeCacheLike | null = defaultCache()): Promise<T | null> {
  if (!cache) return null;
  try {
    const hit = await cache.match(key);
    if (!hit) return null;
    const body = (await hit.json()) as T;
    return body ?? null;
  } catch {
    return null;
  }
}

export async function writeEdgePayload(key: Request, payload: unknown, ttlSeconds: number, cache: EdgeCacheLike | null = defaultCache()): Promise<boolean> {
  if (!cache) return false;
  try {
    await cache.put(
      key,
      new Response(JSON.stringify(payload), {
        headers: { "Content-Type": "application/json", "Cache-Control": `public, max-age=${ttlSeconds}, s-maxage=${ttlSeconds}` },
      })
    );
    return true;
  } catch {
    return false;
  }
}
