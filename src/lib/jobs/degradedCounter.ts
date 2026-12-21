import { getRedis } from "@/lib/cache/redis";

/**
 * How often the feed answers a degraded page.
 *
 * Until now a degraded answer existed only as the `x-cm-degraded` response header and a worker log line, so nobody
 * could say what share of readers get one. That number decides whether a fix worked, and on 21 Dec it was the missing
 * half of a measurement: 40 signed-in Free first pages were all degraded (36 `pool-timeout`, 4 `deadline-fallback`)
 * and there was no way to tell whether that was a bad minute or the normal state of the Free feed.
 *
 * Counted where every answer passes, in the route's exported GET, by reading the header the answer already carries -
 * not at each place that sets it, so a new degraded path cannot be added without being counted, and the deadline
 * fallback is counted without touching its own composition.
 *
 * Two keys per day: one per reason, and one total. Per-day rather than one running total so a rate can be read
 * without a second series, and bounded in number by the reasons the route can emit. They carry no TTL on purpose: a
 * counter that disappears is worse than a counter that is small, and the adapter has no expire call.
 *
 * Read them with any Redis client:
 *   GET cm:feed:degraded:YYYY-MM-DD:all
 *   GET cm:feed:degraded:YYYY-MM-DD:pool-timeout
 *
 * Fire and forget: the increment is never awaited, never retried, and cannot fail the answer. A counter is worth
 * having only if it costs the reader nothing.
 */
export function countDegradedAnswer(res: Response, now: number = Date.now()): void {
  let reason: string | null = null;
  try {
    reason = res.headers.get("x-cm-degraded");
  } catch {
    return;
  }
  if (!reason) return;
  let redis;
  try {
    redis = getRedis();
  } catch {
    return;
  }
  // `getRedis()` can hand back a null when Upstash is unset, and this function's whole contract is that it cannot
  // fail the answer. An existing route cell (`queryBudgetAbort`) mocks it that way, and the unguarded call threw
  // "Cannot read properties of null (reading 'isEnabled')" through the route.
  if (!redis || !redis.isEnabled()) return;
  const day = new Date(now).toISOString().slice(0, 10);
  // The reason comes from this route's own set of words, but it is still bounded and stripped before it becomes a key.
  const safeReason = reason.replace(/[^a-zA-Z0-9-]/g, "").slice(0, 40) || "unknown";
  void Promise.allSettled([
    redis.incr(`cm:feed:degraded:${day}:${safeReason}`),
    redis.incr(`cm:feed:degraded:${day}:all`),
  ]);
}
