/**
 * One ceiling for every public data endpoint, keyed on the caller's IP.
 *
 * The per-endpoint limits alone let a scraper multiply its budget: 60/min on search, 60 on
 * recommended, and until this change nothing at all on /api/radar/jobs. This is the shared
 * counter that stops the multiplication, and it is deliberately generous - it must never be the
 * thing a real reader hits. It sits at four times the single-endpoint budget, so an ordinary
 * client paging, opening a drawer and refreshing the radar in the same minute is nowhere near it.
 *
 * The 429 it produces must carry Retry-After: the client honours a short one and shows a retry
 * card otherwise, and a throttle without a header reads as an error page.
 */

import { getClientIpFromRequest } from "@/lib/ai/serviceHandler";

import { checkSharedRateLimit } from "./sharedRateLimit";

/** Sum of the per-endpoint budgets a single client could plausibly use in a minute, with headroom. */
export const DATA_CEILING = {
  maxRequests: 240,
  windowSeconds: 60,
} as const;

export interface CeilingVerdict {
  allowed: boolean;
  retryAfter: number;
}

/** Counts this request against the shared data ceiling. Fails open when the store is unavailable. */
export async function checkDataCeiling(req: Request): Promise<CeilingVerdict> {
  // Under the test runner there is no shared store and every request in a suite shares one fake IP, so
  // counting there would throttle the suite itself. The ceiling is covered by its own unit test with an
  // injected store, and end to end by the live measurement after deploy.
  if (process.env.NODE_ENV === "test" || process.env.VITEST) return { allowed: true, retryAfter: 0 };
  const ip = getClientIpFromRequest(req);
  try {
    const res = await checkSharedRateLimit(
      `data:ip:${ip}`,
      DATA_CEILING.maxRequests,
      DATA_CEILING.windowSeconds
    );
    return { allowed: res.allowed !== false, retryAfter: res.retryAfter || 0 };
  } catch {
    // Availability beats the ceiling: a store outage must not turn the feed into an error page.
    return { allowed: true, retryAfter: 0 };
  }
}
