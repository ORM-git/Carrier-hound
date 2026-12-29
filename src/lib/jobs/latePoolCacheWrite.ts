/**
 * Write the pool cache from a read that finished late (30 Dec 2026).
 *
 * The pool cache only ever stored a read that finished inside the deadline, and that made the slow state stable: a
 * reader whose pool read missed the deadline wrote nothing, so the next load missed again and paid the same four
 * seconds, while a reader whose read beat the clock wrote once and then hit at 6-13ms for the whole TTL. Two states,
 * both self-sustaining, and only the first read decides which one a reader lands in.
 *
 * The read is not aborted when its deadline expires - the route's late-pool wait re-awaits the same promise and can
 * still serve its rows - so the rows are just as valid when they land four seconds late as when they land in one. This
 * keeps the isolate alive with `waitUntil` and stores them under the key the healthy path would have used.
 *
 * What it is NOT: it does not make a cold read fast. It stops one slow cold read being paid again by every reader who
 * follows it inside the TTL.
 *
 * Every failure is swallowed. A late write must never surface on the response, in the logs as an error, or to the next
 * reader: the worst outcome is the state we were already in, a miss.
 *
 * ORDERING, stated rather than hidden (reviewer, 30 Dec 2026, settled by main). A late write can land AFTER a newer
 * healthy write for the same key and replace fresher rows, and the entry then stands for the rest of the five-minute
 * TTL. The window is small - one reader's read must time out, another reader's read for the same key must finish and
 * write, and then the first must land - and the difference is minutes of age on the same pool.
 *
 * Why that is acceptable, and why no guard is bought to remove it: the cache key carries the query, so a late write and
 * a newer write for the same key return the same pool of rows and differ only in age by minutes, under a five-minute
 * TTL, in a feed where every row is filtered and ranked per reader afterwards. A few minutes of staleness there is a
 * cache doing its job. A guard exists - stamp each write in a response header and have the late write `match` its key
 * first, skipping if the entry is newer than the read's start - and it costs one extra cache read and one header, but
 * it also makes `edgePayloadCache` stop being a dumb read/write pair and start owning a stamp contract two other files
 * have to honour. That is a new way to be wrong, bought to remove a few minutes of staleness nobody can perceive.
 *
 * The rule this follows, for the next person who finds the window and reaches for the guard: if the failure is
 * invisible and bounded, do not buy a contract to remove it.
 */
export function scheduleLatePoolCacheWrite(opts: {
  /** The pool read that missed the deadline. Its result is the same shape the healthy write reads. */
  inFlight: Promise<any> | null | undefined;
  /** The write, bound to the same cache key the healthy path builds. Never called with anything but the read's rows. */
  write: (rows: unknown[]) => Promise<unknown>;
  /** The Workers ExecutionContext's waitUntil. Absent outside the edge runtime, where a detached promise may be killed. */
  waitUntil?: ((p: Promise<unknown>) => void) | null;
}): Promise<boolean> {
  const { inFlight, write, waitUntil } = opts;
  if (!inFlight || typeof inFlight.then !== "function") return Promise.resolve(false);
  const settled = inFlight.then(
    async (result: any): Promise<boolean> => {
      try {
        // The same conditions the healthy write checks: a read that errored, or answered with no rows, is not a pool.
        if (!result || result.error) return false;
        const rows = result.data;
        if (!Array.isArray(rows) || rows.length === 0) return false;
        await write(rows);
        return true;
      } catch {
        return false;
      }
    },
    // A rejected read is not a pool either. This arm exists so the promise this function returns can never reject.
    () => false,
  );
  if (waitUntil) {
    try {
      waitUntil(settled);
    } catch {
      // A runtime that refuses the promise simply does not get the late write.
    }
  }
  return settled;
}
