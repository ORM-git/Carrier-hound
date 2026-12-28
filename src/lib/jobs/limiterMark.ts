/**
 * What the `ratelimit` mark reports: the limiter call's own duration, and when it cannot be known, a fact that says so
 * (28 Dec 2026).
 *
 * The mark used to be `Date.now() - limiterStartedAt`, measured inside the handler, so it included every millisecond of
 * handler work between starting the limiter and awaiting it. 250-545 ms live, and no way to tell a slow limiter from a
 * handler that reached it late.
 *
 * Two ways to get this wrong, and both were nearly shipped:
 *
 *   1. `call?.ms || (now - startedAt)` - `||` treats a real 0 ms call as "no value" and reports the wait instead, so the
 *      mark would show the old number exactly when the limiter is fast, which is the case it exists to distinguish.
 *   2. A call record initialised to `{ ms: 0 }` - a limiter that has not settled yet then reports a **fabricated 0 ms**
 *      that was never measured. A duration whose default is a plausible measurement is how the `serialized` mark lasted
 *      a week.
 *
 * So the call record starts as `null` (not settled), the result carries its own basis, and the caller prints that basis
 * beside the number rather than letting the reader assume every number is a call.
 */
export type LimiterMarkBasis = "call" | "wait" | "none";

export interface LimiterMark {
  ms: number;
  basis: LimiterMarkBasis;
}

export function limiterMarkMs(
  call: { ms: number | null } | null | undefined,
  startedAt: number | null | undefined,
  now: number = Date.now()
): LimiterMark {
  // A settled call, including one that settled inside the same millisecond: 0 is a measurement.
  if (call && typeof call.ms === "number") return { ms: call.ms, basis: "call" };
  // Not settled. The elapsed wait is a real measurement of something else, and it says which.
  if (typeof startedAt === "number") return { ms: now - startedAt, basis: "wait" };
  return { ms: 0, basis: "none" };
}
