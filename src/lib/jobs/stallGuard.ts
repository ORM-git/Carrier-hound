// Stall guard (owner report 6 Dec): a hung personalized feed request used to leave the page on
// skeletons forever - the fetch never resolved, so no error state and no Retry ever appeared.
// Abort the request after FEED_STALL_TIMEOUT_MS so it lands on the same retryable degraded path
// as a network failure. The budget sits above the route's own 12s pool watchdog so the server's
// 503 degraded response wins first and the guard only fires when the response never arrives.
// Parent-signal aborts (query change, unmount) pass through unchanged.
export const FEED_STALL_TIMEOUT_MS = 14000;

export function withStallGuard(parentSignal: AbortSignal | undefined, timeoutMs: number = FEED_STALL_TIMEOUT_MS): { signal: AbortSignal; clear: () => void } {
  const controller = new AbortController();
  const onParentAbort = () => controller.abort(parentSignal!.reason);
  if (parentSignal) {
    if (parentSignal.aborted) controller.abort(parentSignal.reason);
    else parentSignal.addEventListener("abort", onParentAbort, { once: true });
  }
  const timer = setTimeout(() => controller.abort(new Error("feed stall timeout")), timeoutMs);
  return {
    signal: controller.signal,
    clear: () => {
      clearTimeout(timer);
      if (parentSignal) parentSignal.removeEventListener("abort", onParentAbort);
    },
  };
}
