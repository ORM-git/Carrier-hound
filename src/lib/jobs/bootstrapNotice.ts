/**
 * When the "Still loading the list. Try again" line is allowed to appear.
 *
 * The bug this closes (measured 14 Dec on a1093d7b46c1, mobile): the notice read
 * `useSettlesAfter(loadingJobs && no rows && !isDegraded, FEED_BOOTSTRAP_GATE_MS)` and `loadingJobs` starts true at
 * mount, so its three-second clock started before the page-1 request existed. The request itself does not leave until
 * the bootstrap gate opens, which is the same three seconds. So any page 1 slower than the gate was guaranteed to show
 * a retry prompt over skeletons before the request had spent any of its own budget - a reader arriving in that window
 * saw "Still loading the list. Try again" with nothing to tap, which is the most plausible explanation for mobile
 * sessions that opened nothing.
 *
 * The rule: no request started, nothing to be slow about. A request in flight is slow only after the gate has elapsed
 * since THAT request started, so a re-attempt gets its own window instead of inheriting the previous one's.
 */
export function bootstrapNoticeDue(now: number, requestStartedAt: number | null, gateMs: number): boolean {
  if (requestStartedAt === null || !Number.isFinite(requestStartedAt)) return false;
  return now - requestStartedAt >= gateMs;
}
