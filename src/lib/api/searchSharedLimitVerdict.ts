/**
 * The last shared rate-limit verdict this isolate saw, and when (24 Dec).
 *
 * The search route's gate is its in-memory counter; the shared Supabase count is a record, not a blocker. A verdict
 * that comes back denied therefore applies from the NEXT request in this isolate, which is one request of lag on a
 * limit of 180 a minute - nothing a reader can feel, and the caller the shared count exists for (one that spreads
 * across isolates) is still caught, a request later.
 *
 * It lives here rather than in the route because a Next.js route file may export only its handlers and the reserved
 * config names: a test-only reset exported from the route fails the route type check at build time, which is exactly
 * how this module came to exist.
 */
export interface SharedLimitVerdict {
  allowed: boolean;
  retryAfter: number;
  seenAt: number;
}

let lastVerdict: SharedLimitVerdict | null = null;

/** The verdict an earlier request in this isolate recorded, or null when there is none (or it has expired). */
export function readSharedLimitVerdict(): SharedLimitVerdict | null {
  return lastVerdict;
}

/** Record what the shared count said for this request, for the next request in this isolate to read. */
export function recordSharedLimitVerdict(
  verdict: { allowed?: unknown; retryAfter?: unknown } | null | undefined,
  now = Date.now()
): void {
  lastVerdict = {
    allowed: Boolean(verdict?.allowed),
    retryAfter: Number(verdict?.retryAfter) || 0,
    seenAt: now,
  };
}

/** Drop the held verdict: a deny whose own retry window has passed stops applying. */
export function clearSharedLimitVerdict(): void {
  lastVerdict = null;
}

/** Test hook: the verdict survives between cells in one isolate, so a cell that changes it has to be able to clear it. */
export function _resetSharedLimitVerdict(): void {
  lastVerdict = null;
}
