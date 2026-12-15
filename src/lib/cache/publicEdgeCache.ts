/**
 * Shared edge cache for PUBLIC, identical-for-everyone JSON payloads (ticker, anonymous stats).
 *
 * Why: these routes send `s-maxage` but Cloudflare reports cf-cache-status DYNAMIC for them, so every visitor re-ran
 * the Worker and its Supabase queries (ticker measured 6-9 s per call on 5 Dec 2026). This reuses the Workers Cache
 * API layer from edgePayloadCache.ts (already used by /api/radar). Best effort: no Cache API, a read/write error,
 * or the kill switch means the route computes exactly as before.
 *
 * Kill switch: set PUBLIC_EDGE_CACHE_DISABLED=true (strict) to turn it off without a deploy of code.
 * Callers must only pass payloads with no per-user data and must not use it when an Authorization header is present.
 */
import { edgeCacheKey, readEdgePayload, writeEdgePayload } from "@/lib/cache/edgePayloadCache";
import { runtimeFlagOn } from "@/lib/flags/flagOverrides";

export const PUBLIC_EDGE_CACHE_TTL_SECONDS = 120;

export function publicEdgeCacheEnabled(): boolean {
  try {
    return process.env.PUBLIC_EDGE_CACHE_DISABLED !== "true";
  } catch {
    return true;
  }
}

/**
 * The kill switch as it stands now: the environment value plus an admin runtime override
 * (public.admin_flag_overrides, /admin/flags). Never throws; a flag read problem leaves the cache in use.
 */
export async function publicEdgeCacheEnabledNow(): Promise<boolean> {
  if (!publicEdgeCacheEnabled()) return false;
  return !(await runtimeFlagOn("PUBLIC_EDGE_CACHE_DISABLED"));
}

export async function readPublicPayload<T>(reqUrl: string, name: string): Promise<T | null> {
  if (!(await publicEdgeCacheEnabledNow())) return null;
  return readEdgePayload<T>(edgeCacheKey(reqUrl, name));
}

/**
 * `ttlSeconds` lets a caller keep a payload longer than the shared default, for a key whose whole purpose is to
 * outlive the fresh entry (for example the last known good value a route falls back to when its query fails).
 */
export async function writePublicPayload(
  reqUrl: string,
  name: string,
  payload: unknown,
  ttlSeconds: number = PUBLIC_EDGE_CACHE_TTL_SECONDS,
): Promise<void> {
  if (!(await publicEdgeCacheEnabledNow())) return;
  await writeEdgePayload(edgeCacheKey(reqUrl, name), payload, ttlSeconds);
}
