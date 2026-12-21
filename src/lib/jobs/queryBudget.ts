/**
 * The strict pool's cap, derived so a smaller budget cannot leave a cap that outlives it.
 *
 * A CEILING, not a subtraction. Until 21 Dec this was `tierBudget - continuationFloor`, on the reasoning that a cap
 * equal to the tier budget would starve the continuation read that fills a short fallback page. That reasoning
 * double-counted the reserve: the continuation read is paid from FALLBACK_RESERVE_MS, which is already outside the
 * tier budget, so subtracting its floor again took the money from the pool instead. With the query budget clamped to
 * the request deadline the arithmetic went:
 *
 *     budget 6,200 -> reserve 2,066 -> tier 4,134 -> floor 1,500 -> cap min(3,500, 4,134, 4,134 - 1,500) = 2,634
 *
 * The 3,500 ceiling never applied, and a filtered reader read that measures 2,638-2,640ms capped at 2,634: twelve
 * reads of one live page came back continuation-timeout with ONE row where the same twelve had served 25 before the
 * clamp. The cap fired just under what the query needs.
 *
 * A typed ceiling then failed the second measurement: 3,500 sat exactly on the line - the SF query needs
 * 3,430-3,505ms - and 7 of 12 reads answered with nothing. The ceiling is now the tier budget itself, 4,134, which
 * clears the measured read with 600ms of room and still satisfies the invariant exactly rather than loosely.
 *
 * The invariant the numbers satisfy, and the subtraction did not:
 *
 *     cap <= tier budget           a read cannot outlive the tier it belongs to
 *     cap + reserve <= budget      the fallback answer is always affordable (4,134 + 2,066 = 6,200, exactly)
 *     cap >= the pool class needs  4,134 >= the 3,505ms measured for a filtered read on this table
 *
 * The continuation floor needs no term: it is spent from the reserve, which is what is left after the cap is paid.
 */
export function strictCapMs(args: { ceilingMs: number; tierBudgetMs: number }): number {
  return Math.max(400, Math.min(args.ceilingMs, args.tierBudgetMs));
}

/**
 * How long the strict read may keep running after its cap has passed, before it is abandoned.
 *
 * The cap stopped being the moment the read dies and became the moment the answer stops waiting on it (21 Dec). The
 * case that forced it: a filtered SF read measures 3,430-3,505ms against a 3,500ms cap, and one build served ONE row
 * where 25 were due on a 3,506ms read. Six milliseconds late is not a dead read, and the abandoned read had already
 * paid for itself.
 *
 * Bounded three ways so the grace can never outlive the answer it belongs to:
 *
 *     <= GRACE_CAP_MS        the trade. A full-reserve grace would push the worst degraded answer to ~6.2s; past five
 *                            seconds a reader has left, so the extra second buys rows nobody sees.
 *     <= reserveMs           the money left for the fallback answer
 *     <= responseDeadline-now  the request's own ceiling
 *
 * A ZERO here is not a degraded case, it is today's behaviour exactly: abort at the cap, record the timeout, run the
 * ladder. That is what happens when the reserve is spent or the deadline has already passed, and a cell pins it.
 */
export const GRACE_CAP_MS = 1_000;

export function softGraceMs(args: {
  reserveMs: number;
  responseDeadline: number;
  now: number;
  /**
   * What the ladder must keep for itself. The grace is taken from the room between the cap and the response deadline,
   * and that room is also where the plain pool and the window ladder run: without this term a request whose every
   * read is over budget would spend its grace on the strict read and then hit the deadline instead of the ladder,
   * which is a behaviour change nobody asked for. Expressed in the rung floor the route already uses, so the grace can
   * never be the reason a rung does not get to try.
   */
  ladderReserveMs: number;
}): number {
  const room = args.responseDeadline - args.now - args.ladderReserveMs;
  if (room <= 0) return 0;
  return Math.max(0, Math.min(GRACE_CAP_MS, args.reserveMs, room));
}
