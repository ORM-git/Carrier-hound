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

import { resolveLimitStore } from "./limitStore";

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
  const store = resolveLimitStore();
  if (!store) return { allowed: true, retryAfter: 0 };
  const ip = getClientIpFromRequest(req);
  try {
    const res = await store(`data:ip:${ip}`, DATA_CEILING.maxRequests, DATA_CEILING.windowSeconds);
    // The shared store answers an outage as `allowed: false, source: "unavailable"` rather than throwing.
    // Nothing was counted in that case, so it must not become a 429: availability beats the ceiling.
    if (res?.source === "unavailable") return { allowed: true, retryAfter: 0 };
    return { allowed: res?.allowed !== false, retryAfter: res?.retryAfter || 0 };
  } catch {
    // Availability beats the ceiling: a store outage must not turn the feed into an error page.
    return { allowed: true, retryAfter: 0 };
  }
}
