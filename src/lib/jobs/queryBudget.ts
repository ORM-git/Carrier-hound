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
