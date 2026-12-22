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
 * It deliberately does not observe the arms' own promises. Two earlier versions of this hedge did, and in the harness they
 * never fired even while `Promise.all` resolved - a hedge that depends on a builder's thenable semantics is a hedge that can
 * silently do nothing. This one owns its own read, so it cannot.
 *
 * A hedged read that comes back empty resolves nothing, so the race falls to the primary and the caller's own fallback
 * ladder decides. That is what makes a fast "200 with no rows" structurally unreachable here rather than merely untested.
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
  /** One fresh read of the arm that answers fastest, issued only when the hedge fires. */
  readFastArm: () => Promise<{ data?: any[] | null; error?: any }>;
  /** Merges the hedged arm's rows the same way the full read merges both. */
  merge: (rows: any[]) => any[];
  /** How long the primary gets before the hedge fires. */
  delayMs: number;
  /** Called when the hedge wins, for the route's own timing marks. */
  onHedge?: (rows: number) => void;
}

export function hedgePoolArms(args: ArmHedgeArgs): Promise<ArmHedgeResult> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const hedged = new Promise<ArmHedgeResult>((resolve) => {
    timer = setTimeout(() => {
      Promise.resolve()
        .then(() => args.readFastArm())
        .then((res) => {
          const rows = res?.error || !Array.isArray(res?.data) ? [] : res.data;
          // Nothing arrived: offer nothing, so the primary decides. Resolving with an empty pool here would turn a slow read
          // into a fast "no jobs match you", which is worse than the 503 it replaced.
          if (rows.length === 0) return;
          args.onHedge?.(rows.length);
          // A merge that throws must not reject the race: the primary is still running, and a hedge that cannot be
          // assembled should cost the reader nothing rather than turn a slow pool into an error. Falling through
          // leaves this promise pending, so Promise.race keeps waiting on the primary.
          try {
            resolve({ data: args.merge(rows), error: null, armsPartial: true });
          } catch {
            return;
          }
        }, () => undefined);
    }, Math.max(1, args.delayMs));
  });
  return Promise.race([args.primary, hedged]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}
