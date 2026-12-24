/**
 * The arm hedge: stop the response waiting for a pool arm that cannot land in time.
 *
 * Why it exists (22 Dec, live): the strict pool is two arm queries - the saved-country arm and the remote arm - and the
 * response waited for the slower one. A paying reader got a 503 with zero rows on New York and San Francisco (Pro 3,962ms
 * and 4,134ms, sitting exactly on the 4,134ms strict cap) while a guest got 25 rows on the same cities in the same minute
 * (936ms and 1,099ms). The remote arm answers in a few hundred milliseconds; waiting for the other one buys nothing when the
 * wait ends in an empty answer, because the rows the first arm already had are thrown away with it.
 *
 * Two rules, and they are the whole contract:
 *
 * 1. The hedged read happens ONLY if the primary is still outstanding at the delay. A pool that answers normally makes
 *    exactly the reads it always made - the timer is cleared the moment the primary settles, so the hedged read is never
 *    issued at all.
 * 2. A hedged answer is MARKED (`armsPartial: true`). A page built from one arm has seen less of the corpus than a page built
 *    from two, and an unmarked thin answer is the failure this exists to avoid: it reads as complete.
 *
 * The hedged answer is the FIRST ARM THAT ANSWERS from the delay onward, not a fresh read of a named arm (23 Dec). The
 * first version named the remote arm as its winner: in a colo where the remote arm is the slow one, the hedge then waited
 * the delay, issued a SECOND remote read, and served that arm's rows alone - no faster than the merge it replaced, and
 * narrower than it, because a country arm that had already answered was dropped. A hedge that names its winner is not a
 * hedge; the whole point is that the first answer wins. The arms handed in are the reads the pool is already making, so
 * the hedge issues no read of its own and cannot duplicate one.
 *
 * An arm that answers with no rows resolves nothing, so the race falls to the primary and the caller's own fallback ladder
 * decides. That is what makes a fast "200 with no rows" structurally unreachable here rather than merely untested.
 */
export interface ArmHedgeResult {
  data: any[] | null;
  error: any;
  /** True only when this answer came from the hedged read instead of the full pool. */
  armsPartial?: boolean;
}

export interface ArmHedgeArgs {
  /** The normal read: both arms, merged. */
  primary: Promise<ArmHedgeResult>;
  /**
   * The arm reads already in flight, in the order the caller started them. The hedge does NOT read anything itself: when
   * the delay expires it takes whichever of these settles first from that moment, which is the first answer that exists
   * rather than a second attempt at a named arm.
   */
  arms: Array<Promise<{ data?: any[] | null; error?: any }>>;
  /** Merges the hedged arm's rows the same way the full read merges both. */
  merge: (rows: any[]) => any[];
  /** How long the primary gets before the hedge fires. */
  delayMs: number;
  /** Called when the hedge wins, for the route's own timing marks: which arm answered and how many rows it carried. */
  onHedge?: (rows: number, armIndex: number) => void;
}

export function hedgePoolArms(args: ArmHedgeArgs): Promise<ArmHedgeResult> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const hedged = new Promise<ArmHedgeResult>((resolve) => {
    timer = setTimeout(() => {
      void (async () => {
        // Whichever arm answers first from here. An arm that already settled answers immediately - which is the case the
        // named-arm version handled worst, because it re-read that arm instead of using the answer already in hand.
        const pending = new Set(args.arms.map((_, index) => index));
        while (pending.size > 0) {
          const settled = await Promise.race(
            [...pending].map(async (index) => ({ index, res: await args.arms[index].catch(() => null) })),
          );
          pending.delete(settled.index);
          const rows = settled.res?.error || !Array.isArray(settled.res?.data) ? [] : settled.res.data;
          // An arm with nothing to offer does not decide the race: wait for the other one, and if neither has rows the
          // hedge resolves nothing so the primary decides. Resolving empty here would turn a slow read into a fast
          // "no jobs match you", which is worse than the 503 it replaced.
          if (rows.length === 0) continue;
          args.onHedge?.(rows.length, settled.index);
          // A merge that throws must not reject the race: the primary is still running, and a hedge that cannot be
          // assembled should cost the reader nothing rather than turn a slow pool into an error. Falling through
          // leaves this promise pending, so Promise.race keeps waiting on the primary.
          try {
            resolve({ data: args.merge(rows), error: null, armsPartial: true });
          } catch {
            // fall through to the next arm
          }
          return;
        }
      })();
    }, Math.max(1, args.delayMs));
  });
  return Promise.race([args.primary, hedged]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}
