/**
 * Flag SEARCH_EDGE_CACHE_ENABLED, default OFF (strict "true"): origin half of an edge cache for the guest search page.
 * Adds "Cache-Control: public, s-maxage=30, stale-while-revalidate=60" ONLY to a guest first-page 200:
 * no Authorization header, no ?id=, no cursor, page 1, status 200, and no Cache-Control already set (a stable-session response keeps its no-store).
 * Everything else is returned untouched. The edge needs a Cache Rule that also bypasses requests carrying an Authorization header.
 */
export const SEARCH_EDGE_CACHE_FLAG = "SEARCH_EDGE_CACHE_ENABLED";
export const searchEdgeCacheEnabled = (v: string | undefined | null): boolean => v === "true";
export const GUEST_EDGE_CACHE_CONTROL = "public, s-maxage=30, stale-while-revalidate=60";

export function applyGuestEdgeCache<T extends Response>(req: Request, res: T, enabled: boolean): T {
  if (!enabled || res.status !== 200 || res.headers.has("cache-control")) return res;
  if (req.headers.get("authorization")) return res;
  let q: URLSearchParams;
  try { q = new URL(req.url).searchParams; } catch { return res; }
  if (q.has("id") || q.get("cursor")) return res;
  const page = parseInt(q.get("page") || "1", 10);
  if (!Number.isFinite(page) || page > 1) return res;
  try {
    res.headers.set("Cache-Control", GUEST_EDGE_CACHE_CONTROL);
    res.headers.append("Vary", "Authorization");
  } catch { /* immutable headers: serve as is */ }
  return res;
}
