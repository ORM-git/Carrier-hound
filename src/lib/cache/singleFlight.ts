/**
 * Former cross-request request coalescing, now a per-call pass-through.
 *
 * The old version kept a module-level Map of in-flight promises so concurrent
 * requests shared one loader. On Cloudflare Workers a promise created by one
 * request cannot be awaited by a later request ("promise created by a request
 * that has since ended"), and a stuck or poisoned entry made every later
 * request in the isolate fail with HTTP 500.
 *
 * Contract now:
 * - the loader runs once per call and its promise is returned to that caller only;
 * - nothing is held across requests (no module-level promise, no Map);
 * - a rejection or a synchronous throw reaches the caller as a rejected promise;
 * - callers keep their own TTL caches (data, never promises), which are safe to share.
 *
 * The export names stay so existing callers keep working.
 */
export function singleFlight<T>(_key: string, loader: () => Promise<T>): Promise<T> {
  try {
    return Promise.resolve(loader());
  } catch (err) {
    return Promise.reject(err);
  }
}

/** Always 0: nothing is kept in flight across requests (test/diagnostic helper). */
export function singleFlightPending(): number {
  return 0;
}
