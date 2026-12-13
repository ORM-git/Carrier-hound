/**
 * The seam between the data endpoints and the shared rate-limit store.
 *
 * Production always uses the real store. Tests inject a fake counter through
 * `globalThis.__cmRateLimitStore` so the limits can actually be tripped - a limiter no test can
 * reach is a limiter that stops working without anyone noticing.
 *
 * Under the test runner with nothing injected the answer is "no store", and callers allow the
 * request: there is no shared store there and every request in a suite shares one fake IP, so
 * counting would throttle the suite rather than the thing under test.
 */

import { checkSharedRateLimit } from "./sharedRateLimit";

export interface LimitVerdict {
  allowed: boolean;
  retryAfter: number;
  /**
   * Where the verdict came from. The shared store reports an outage as a verdict rather than an exception:
   * it catches the failure, records it, and answers `allowed: false` with `source: "unavailable"`. Nothing
   * was counted in that case, so a caller must not read it as "over the limit".
   */
  source?: "shared" | "memory" | "unavailable";
}

export type LimitFn = (key: string, maxRequests: number, windowSeconds: number) => Promise<LimitVerdict>;

const INJECTED = "__cmRateLimitStore";

export function resolveLimitStore(): LimitFn | null {
  const injected = (globalThis as unknown as Record<string, unknown>)[INJECTED];
  if (typeof injected === "function") return injected as LimitFn;
  if (process.env.NODE_ENV === "test" || process.env.VITEST) return null;
  return async (key, maxRequests, windowSeconds) => {
    const res = await checkSharedRateLimit(key, maxRequests, windowSeconds);
    return { allowed: res.allowed, retryAfter: res.retryAfter, source: res.source };
  };
}

/** One endpoint's per-IP budget. Fails open when there is no store or the store throws. */
export async function checkEndpointLimit(
  ip: string,
  endpoint: string,
  maxRequests: number,
  windowSeconds: number
): Promise<LimitVerdict> {
  const store = resolveLimitStore();
  if (!store) return { allowed: true, retryAfter: 0 };
  try {
    const res = await store(`${endpoint}:ip:${ip}`, maxRequests, windowSeconds);
    // An outage is a verdict, not an exception: nothing was counted, so it must not refuse the request.
    if (res?.source === "unavailable") return { allowed: true, retryAfter: 0 };
    return { allowed: res?.allowed !== false, retryAfter: res?.retryAfter || 0 };
  } catch {
    // Availability beats the throttle: a store outage must not turn the feed into an error page.
    return { allowed: true, retryAfter: 0 };
  }
}
