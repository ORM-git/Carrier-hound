/**
 * Load win (d): guest-shareable shared-cache entry for GET /api/jobs/recommended, behind
 * RECOMMENDED_GUEST_SHARED_CACHE_ENABLED (server, strict "true", default OFF). Also needs RANKING_POOL_VERSION and Upstash;
 * without either nothing is cached. It reuses sharedSearchCache (same safety rules as the search route cache), with
 * route "/api/jobs/recommended" in the key, so a recommended body can never be served for a search URL or the reverse.
 *
 * Safety (all enforced by sharedSearchCache unless noted):
 *  - only requests with NO Authorization header are read or stored; signed-in Free/Pro bypass.
 *  - the key holds the whole query string, so onboarding answers passed as query params are part of the key.
 *  - a body is stored only if isPro is false and no job carries a matchScore (a personalised guest preview is never stored).
 *  - a degraded (pool-timeout) answer is never stored (this wrapper): a retry must be able to produce the full list.
 *  - lock-location-salary and salary-normalization flag states are part of the key's schema version.
 *  - any cache error = the normal path.
 * Disclosed behaviour: a fresh hit is returned before the per-IP rate limit (as SEARCH_CACHE_BEFORE_LIMITER does for
 * search), so it costs no database call and is not counted by the limiter.
 */
import { sharedSearchCache, SHARED_RESPONSE_CACHE_FLAG } from "@/lib/cache/sharedResponseCache";

export const RECOMMENDED_GUEST_CACHE_FLAG = "RECOMMENDED_GUEST_SHARED_CACHE_ENABLED";
export const recommendedGuestCacheEnabled = (v: string | undefined | null): boolean => v === "true";

export async function withRecommendedGuestCache(
  req: Request,
  env: (name: string) => string | undefined,
  handler: () => Promise<Response>,
  opts: Parameters<typeof sharedSearchCache>[2] = {},
): Promise<Response> {
  if (!recommendedGuestCacheEnabled(env(RECOMMENDED_GUEST_CACHE_FLAG))) return handler();
  // sharedSearchCache is gated on its own flag name: answer it from ours so this route has its own switch.
  const scopedEnv = (n: string) => (n === SHARED_RESPONSE_CACHE_FLAG ? "true" : env(n));
  const cache = await sharedSearchCache(req, scopedEnv, { ...opts, route: "/api/jobs/recommended", allowStale: false });
  if (cache.hit) return cache.hit;
  const res = await handler();
  if (res.headers.get("x-cm-degraded")) return res;
  // A short page is never stored (owner, 13 Dec: the list must not stop). Serving a stored short body back to the next
  // guest would hand them an end-of-list the route could have filled from a rung, and it would keep doing it for the
  // entry's whole life. Only a page that filled, or one that says there is more, is worth sharing.
  if (await isShortPageBody(res)) return res;
  return cache.store(res);
}

/** True when the body reports fewer rows than the page it asked for and claims there is nothing after it. */
async function isShortPageBody(res: Response): Promise<boolean> {
  try {
    const body = await res.clone().json();
    const jobs = Array.isArray(body?.jobs) ? body.jobs.length : null;
    const pageSize = Number(body?.pageSize);
    if (jobs === null || !Number.isFinite(pageSize) || pageSize <= 0) return false;
    return jobs < pageSize && !body?.hasNextPage;
  } catch {
    return false;
  }
}
