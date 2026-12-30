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
/**
 * The late writes this isolate has scheduled and not yet seen settle, so a test can wait for them.
 *
 * Inert outside tests: `NODE_ENV !== "test"` leaves it empty and nothing reads it. It exists because a late write
 * outlives the response by design, which in a test means it can outlive the cell that caused it and land in the next
 * cell's bookkeeping - a put appearing in an array that was reset a moment ago. That made two route cells red at a head
 * that changed nothing in their file, which is worse than a cell that cannot fail: a cell that is wrong only sometimes
 * teaches people to skip reds.
 */
export const pendingLatePoolCacheWrites = new Set<Promise<boolean>>();
const tracksPending = () => process.env.NODE_ENV === "test";

/**
 * How many late writes this isolate has scheduled, counted only under test (30 Dec 2026).
 *
 * One request must schedule at most one. A request whose pool read is retried can otherwise leave two live promises
 * pointing at the same key - the retry's and the first one's - and both schedule a write. The writes carry the same key
 * and the same rows, so it is benign in production, which is the reason to fix it calmly rather than the reason to leave
 * it. `schedules` and `distinctReads` are inert outside tests; `landed` and `failed` are not - they are read in
 * production by the log line at the route's scheduling site.
 */
export const lateWriteStats = { schedules: 0, distinctReads: 0, landed: 0, failed: 0 };
/**
 * Count one settled late write, whatever the answer, and hand the answer back (30 Dec 2026).
 *
 * NOT gated on NODE_ENV, deliberately. `schedules` and `distinctReads` above answer a question only a test asks; these
 * two answer the one question about the live cache nobody could answer - when a bad window clusters misses, how many of
 * the reads that missed it went on to fill the key they missed. A counter that moves only under test cannot say that, and
 * the bad window is the only weather this cache exists for. One integer increment per settled late write, on a path that
 * has just done a network write.
 */
const settleLate = (landed: boolean): boolean => {
  if (landed) lateWriteStats.landed += 1;
  else lateWriteStats.failed += 1;
  return landed;
};
/**
 * The last promise the scheduling site handed us. A second, different promise reaching the site in the same isolate is
 * the retry replacing a failed read - the case where a request-level guard would block the live read and turn a benign
 * duplicate into no write at all. Counted so that question is answered by a number rather than by a reading.
 */
let lastReadScheduled: unknown = null;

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
  // Unconditional: one integer increment on a path that already does a network write, and an env gate made the cell
  // read a delta of 0 in the worker that runs it (runner, 30 Dec).
  lateWriteStats.schedules += 1;
  if (inFlight !== lastReadScheduled) {
    lastReadScheduled = inFlight;
    lateWriteStats.distinctReads += 1;
  }
  const settled = inFlight.then(
    async (result: any): Promise<boolean> => {
      try {
        // The same conditions the healthy write checks: a read that errored, or answered with no rows, is not a pool.
        if (!result || result.error) return settleLate(false);
        const rows = result.data;
        if (!Array.isArray(rows) || rows.length === 0) return settleLate(false);
        await write(rows);
        return settleLate(true);
      } catch {
        return settleLate(false);
      }
    },
    // A rejected read is not a pool either. This arm exists so the promise this function returns can never reject.
    () => settleLate(false),
  );
  if (tracksPending()) {
    pendingLatePoolCacheWrites.add(settled);
    void settled.finally(() => { pendingLatePoolCacheWrites.delete(settled); });
  }
  if (waitUntil) {
    try {
      waitUntil(settled);
    } catch {
      // A runtime that refuses the promise simply does not get the late write.
    }
  }
  return settled;
}
