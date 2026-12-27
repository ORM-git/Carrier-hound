// Stall guard (owner report 6 Dec): a hung personalized feed request used to leave the page on
// skeletons forever - the fetch never resolved, so no error state and no Retry ever appeared.
// Abort the request after FEED_STALL_TIMEOUT_MS so it lands on the same retryable degraded path
// as a network failure. The budget sits above the route's own 12s pool watchdog so the server's
// 503 degraded response wins first and the guard only fires when the response never arrives.
// Parent-signal aborts (query change, unmount) pass through unchanged.
// The timer is paired with clearTimeout in the finally below, so a completed run never leaves a
// live timer behind (scripts/test-lifecycle-cleanup.ts contract).
//
// Owner report 9 Dec: a cold first page answered in 15.3s and the old 14s budget turned that
// success into "Couldn't load jobs". A slow answer must land, never become an error, so the budget
// is now 30s (2x the worst cold start measured) and a stall or transport failure gets ONE bounded
// retry (withStallGuardRetry) before the retryable degraded state is shown. Worst case on screen:
// 60s of skeletons, then the same Retry the user already had.
export const FEED_STALL_TIMEOUT_MS = 30000;
/** Bounded retries after a stall or a transport failure: one, so the total wait is bounded at 2x the budget. */
export const FEED_STALL_RETRIES = 1;

export async function withStallGuard<T>(
  parentSignal: AbortSignal | undefined,
  run: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number = FEED_STALL_TIMEOUT_MS
): Promise<T> {
  const controller = new AbortController();
  const onParentAbort = () => controller.abort(parentSignal!.reason);
  if (parentSignal) {
    if (parentSignal.aborted) controller.abort(parentSignal.reason);
    else parentSignal.addEventListener("abort", onParentAbort, { once: true });
  }
  const timer = setTimeout(() => controller.abort(new Error("feed stall timeout")), timeoutMs);
  try {
    return await run(controller.signal);
  } finally {
    clearTimeout(timer);
    if (parentSignal) parentSignal.removeEventListener("abort", onParentAbort);
  }
}

/**
 * Run under the stall guard, retrying once when the guard fires or the transport fails.
 * A parent abort (query change, unmount, navigation) is never retried: that is the caller
 * changing its mind, not a slow server. Each attempt gets its own timer, so no timer outlives
 * the attempt that created it.
 */
export async function withStallGuardRetry<T>(
  parentSignal: AbortSignal | undefined,
  run: (signal: AbortSignal) => Promise<T>,
  { timeoutMs = FEED_STALL_TIMEOUT_MS, retries = FEED_STALL_RETRIES }: { timeoutMs?: number; retries?: number } = {}
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    if (parentSignal?.aborted) throw parentSignal.reason ?? new Error("aborted");
    try {
      return await withStallGuard(parentSignal, run, timeoutMs);
    } catch (error) {
      if (parentSignal?.aborted) throw error;
      lastError = error;
    }
  }
  throw lastError;
}
