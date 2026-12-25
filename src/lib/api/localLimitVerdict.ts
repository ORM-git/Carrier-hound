/**
 * The last shared rate-limit verdict an isolate saw (24 Dec).
 *
 * The feed's rate-limit gate is local now: the in-memory counter answers before any network call, and the shared
 * Supabase check is a record whose verdict applies from the NEXT request in the same isolate. That verdict has to live
 * somewhere both the route and its test can reach, and it cannot live in the route file: a Next.js route module may only
 * export the names the framework expects, so an exported test hook there is rejected by `next build` even when `tsc` and
 * eslint are both clean. It lives here instead, where exporting it is ordinary.
 *
 * Nothing in this module talks to the network, reads a header or decides an answer; it is the one piece of state the
 * gate carries between requests.
 */

export type SharedLimitVerdict = {
  allowed: boolean;
  retryAfter: number;
  seenAt: number;
};

let lastVerdict: SharedLimitVerdict | null = null;

/** What the previous request in this isolate learned from the shared count, or null when it learned nothing. */
export function readSharedLimitVerdict(): SharedLimitVerdict | null {
  return lastVerdict;
}

/** Record what the shared count said, so the next request in this isolate can apply it. */
export function recordSharedLimitVerdict(verdict: SharedLimitVerdict | null): void {
  lastVerdict = verdict;
}

/** Test hook: the verdict survives between cells in one isolate, so a cell that changes it has to be able to clear it. */
export function resetSharedLimitVerdict(): void {
  lastVerdict = null;
}
