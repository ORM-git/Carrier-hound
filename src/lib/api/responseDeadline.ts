import { createLogger } from "@/lib/observability/logger";

const log = createLogger({ context: { module: "api/responseDeadline" } });

/**
 * A route must answer inside a wall-clock budget, or the caller waits on a request that will never settle.
 *
 * The bug this closes (feed path, 10-11 Dec): every await before a route's own pool budget was unbounded -
 * auth.getUser, the entitlement/preferences/resume group, the shared rate-limit RPC, and the Redis reads.
 * A pool watchdog bounds only the queries it wraps, so one stuck call above it produced a request with no
 * response at all: the client's stall guard never fired (nothing aborted), the handler's timing entry never
 * finished, and the feed sat on skeletons until the tab was reloaded. The fix is one deadline around the
 * whole handler, not one timeout per await, because the class of bug is "anything on this path can wait
 * forever", not "this particular call is slow".
 *
 * The work is NOT cancelled on expiry (a Response cannot be un-sent, and a handler that is merely slow is
 * allowed to finish its writes): the losing branch is detached with a catch so a late rejection can never
 * surface as an unhandled rejection after the response went out.
 */

/** Env name that overrides the recommended feed's deadline. Unset or unparsable keeps the default bound. */
export const RECOMMENDED_DEADLINE_ENV = "RECOMMENDED_RESPONSE_DEADLINE_MS";

/**
 * The jobs search route's own override name (17 Dec). Its default is the same DEFAULT_RESPONSE_DEADLINE_MS the
 * recommended feed uses, on purpose: two routes serving the same page should fail at the same point, and the number
 * lives in one place.
 *
 * Search had no request-level deadline at all until this. Measured on build 0c0f80fb9524: a page's own first feed
 * load ran 36,951ms and came back 502, which is the platform killing the connection, not this app answering. Its
 * per-stage budgets add up - the reason this module exists - and the awaits above the query budget (auth.getUser,
 * the entitlement and preference reads) have no budget at all.
 */
export const SEARCH_DEADLINE_ENV = "JOBS_SEARCH_RESPONSE_DEADLINE_MS";

/**
 * Route-level default: the answer time the reader actually waits for.
 *
 * This used to be 20s, chosen to sit above the route's own query budget (8s) so a slow-but-healthy answer still
 * landed. That reading treats the per-stage budgets as the bound, and they are not: they add up. Pre-pool reads 1.5s
 * + tier 5.5s + windowed 2.5s + cheap 2s + Pro hydration 2s is nearly 12s on a stalled database, and the measured
 * Pro feed was 12.7-28.5s while the same route answered Free in 3.7-4.0s. A stage budget bounds one read; this
 * bounds the request.
 *
 * 6500 leaves room for the healthy path (Free measures 3.7-4.0s, Pro adds a hydration slice of at most 2s) and for
 * a slow day, without letting the page drift back toward the number that started this work. Every stage inside the
 * route derives its own deadline from this one, so lowering it shortens the whole request rather than one stage.
 *
 * RAISED TO 9000 ON 25 DEC, for the guest whose place filter never got an answer. Measured signed out on this route:
 * a lone `location=San Francisco` answers 25 rows in 3.6s, and the same place plus `jobType` and `remoteOnly` was cut
 * at 6217ms with a 503 `deadline-empty`. The place predicate is not the cost - the search route serves the same
 * filter in 817ms of database time - it is the pool build and the ladder above it, which 6500 does not fit. So the
 * choice is a slower answer or no answer: at 9000 the same request lands inside the bound, and a reader who picked a
 * city stops meeting an error that tells them nothing about the filter. The trade is stated rather than hidden: the
 * worst case a reader waits is now this plus FALLBACK_ALLOWANCE_MS (12.1s), and the search route has carried 9000
 * since 24 Dec for the same class of cut. Not a licence to raise it again - a bound that keeps growing is the 20s
 * this constant came from.
 *
 * The rule for anyone adding a stage: per-stage budgets bound each read, one wall-clock deadline bounds the
 * request, and the second is what the user experiences. Adding a stage budget does not make the total safe.
 */
export const DEFAULT_RESPONSE_DEADLINE_MS = 9000;

/**
 * The search route's own default deadline (24 Dec 2026).
 *
 * Separate from DEFAULT_RESPONSE_DEADLINE_MS on purpose: that one also defaults the recommended route, and the two move
 * on their own evidence - search on 24 Dec, recommended on 25 Dec, both 9000 now. They stay two numbers so that changing
 * one is changing one.
 *
 * Why 9000. The windowed search budget is `deadline - SEARCH_WINDOWED_RESERVE_MS (3100)`, so at 6500 it is 3400ms, and
 * that figure was sized against "the slowest measured single read (1818ms, San Francisco)". Measured on 24 Dec a cold
 * search read costs 3.4-5.0 seconds: twelve of seventeen probe reads were cut at exactly that budget and answered 503
 * with `jobs: []`. The 1818ms premise expired; the arithmetic was never wrong. At 9000 the budget is 5900ms, which covers
 * every one of those twelve with the 2400ms ladder floor and the 700ms send intact.
 *
 * The cost, stated where the next reader will find it: a guest's slowest read waits up to ~8.3s instead of ~6.4s. A slow
 * page is the trade for a page at all - a 503 carrying `jobs: []` reads as "no jobs match", which is the outcome the owner
 * objects to most and the one a first-time visitor meets.
 */
export const SEARCH_DEFAULT_RESPONSE_DEADLINE_MS = 9000;
export const MIN_RESPONSE_DEADLINE_MS = 500;

/**
 * What it costs to format a page's rows and send the response, once the scan has stopped. Held back from the request
 * deadline so a windowed scan that runs out of budget can still answer what it found instead of losing it to the
 * wrapper's empty 503 (17 Dec, measured: the rows were found and thrown away at 6.6s).
 */
export const SEARCH_SEND_RESERVE_MS = 700;

/**
 * Query time the post-budget ladder's floor needs AFTER the windowed budget expires. Measured by the ladder work on
 * 17-18 Dec; it is a separate number from the send cost because the floor will be tuned and the send will not.
 *
 * Tuned 1500 -> 2400 on 22 Dec, against three live reads of three queries (build a3545c85087c, guest, three reads
 * each): Nashik db 313/403/848ms, San Francisco db 1514/1518/1818ms, remote+India db 558/1073/1458ms. The ladder gets
 * ONE narrowed read, so a floor under the slowest read a reader actually waits on abandons that read before the
 * database can answer it - on San Francisco the old floor expired 18-318ms before the slowest measured read came back.
 * 2400 clears 1818 with margin. The budget gives up the same 900, so the total is unchanged (see below).
 */
export const SEARCH_LADDER_FLOOR_MS = 2400;

/**
 * Held back from the request deadline for a windowed scan, in two named parts: the ladder's floor, then the send.
 * Never one hardcoded total - a change to either part has to move the arithmetic with it, which is what the test pins.
 */
export const SEARCH_POST_BUDGET_RESERVE_MS = SEARCH_LADDER_FLOOR_MS;
export const SEARCH_WINDOWED_RESERVE_MS = SEARCH_SEND_RESERVE_MS + SEARCH_POST_BUDGET_RESERVE_MS;

/** Below this a windowed scan cannot do useful work, so a nearly-expired request keeps a floor and lets the wrapper answer. */
export const SEARCH_WINDOWED_MIN_BUDGET_MS = 400;

/**
 * The windowed search branch's budget: the configured budget, or whatever is left before the request deadline once the
 * ladder floor and the send are held back - whichever is smaller. With the production numbers (configured 8000,
 * deadline 9000 since 24 Dec) that is 9000 - 3100 = 5900ms, so the budget expires at 5.9s, the floor gets its 2.4s, the
 * send gets its 0.7s, and the request still lands inside the deadline. At the previous 6500 this was 3400ms, sized against
 * a slowest measured read of 1818ms; a cold read now costs 3.4-5.0s, so 3400 cut twelve of seventeen probe reads into a
 * 503 with an empty list. See SEARCH_DEFAULT_RESPONSE_DEADLINE_MS for the measurement and the trade.
 *
 * A caller that passes no deadline (anything that is not the wrapped route) keeps the configured budget unchanged.
 */
/**
 * Why a page was cut short, as ONE value.
 *
 * The body's `partialReason` and the `x-cm-partial` header both read this, so the two cannot name different reasons -
 * they did when each carried its own expression: the body spread `partialReason` twice (the later, deadline, spread won)
 * while the header's ternary put budget first, so a read that both cut and timed out said "deadline" in the body and
 * "budget" in the header. Deadline wins here because it is the outer bound and because it is what the body already did.
 *
 * `ladder` is the third reason (20 Dec): the scan finished inside its budget with a short page, and the widening that
 * fills a short page - a rung, or the tail - was dropped because there was no time left to run it. The page is the same
 * shape as the other two cuts (real rows, more behind them, no claim to be the end of the list) and it was the one cut
 * that said nothing at all: measured live on 7ee39c80, a page-3 read answered 200 in 4.3s with 22 rows,
 * `hasNextPage: false` and `nextCursor: null`, with no `partial` in the body and no `x-cm-partial` header, and the next
 * identical read returned 25 rows with `x-cm-relaxed: place`. It ranks below both time bounds because it is what is
 * left once the scan itself finished: where the budget cut and the ladder drop are both set, the scan ran out of budget,
 * and that is the fact worth naming.
 */
export function cutReasonFor(budgetCut: boolean, deadlineCut: boolean, ladderCut = false): "budget" | "deadline" | "ladder" | null {
  if (deadlineCut) return "deadline";
  if (budgetCut) return "budget";
  if (ladderCut) return "ladder";
  return null;
}

export function resolveWindowedBudgetMs(
  configuredBudgetMs: number,
  deadlineAt: number | undefined,
  now: number = Date.now(),
): number {
  if (typeof deadlineAt !== "number" || !Number.isFinite(deadlineAt)) return configuredBudgetMs;
  const remaining = deadlineAt - now - SEARCH_WINDOWED_RESERVE_MS;
  return Math.min(configuredBudgetMs, Math.max(SEARCH_WINDOWED_MIN_BUDGET_MS, remaining));
}

/**
 * An unset, empty or unparsable override keeps the default: a bad env value must not remove the bound.
 *
 * `defaultMs` lets a route carry its own default without moving every other route's (24 Dec: the search route's 9000). It
 * defaults to DEFAULT_RESPONSE_DEADLINE_MS, so every existing caller is unchanged.
 */
export function resolveResponseDeadlineMs(
  raw: string | undefined | null,
  defaultMs: number = DEFAULT_RESPONSE_DEADLINE_MS,
): number {
  const parsed = Number.parseInt(raw ?? "", 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return defaultMs;
  return Math.max(MIN_RESPONSE_DEADLINE_MS, parsed);
}

type Outcome<T> = { kind: "settled"; value: T } | { kind: "expired" };

/**
 * A forced deadline, for proving the fallback on a live build.
 *
 * The deadline fallback only runs when a request runs out of time, and a client cannot make that happen - 21 Dec: two rows
 * could not be verified live for exactly this reason. So this exists to be switched on deliberately and never otherwise.
 *
 * Two keys, both required: the environment flag AND the request header. Either one alone does nothing, which is what keeps
 * a normal request - or a curious caller who guesses the header - from reaching it, and a test pins both halves.
 */
export const SEARCH_DEADLINE_FORCE_ENV = "SEARCH_DEADLINE_FORCE_DEBUG";
export const SEARCH_DEADLINE_FORCE_HEADER = "x-cm-force-deadline";

export function forceDeadlineRequested(req: Request | undefined | null, env: (name: string) => string | undefined): boolean {
  try {
    if (!req) return false;
    if (env(SEARCH_DEADLINE_FORCE_ENV) !== "true") return false;
    return req.headers.get(SEARCH_DEADLINE_FORCE_HEADER) === "1";
  } catch {
    return false;
  }
}

/**
 * Runs `work` under a wall-clock budget. Resolves with work's value when it settles in time, otherwise with
 * `onExpire(elapsedMs)` - which must return the same type, normally a degraded answer the client handles.
 * The timer is always cleared, and a rejection from the losing branch is swallowed rather than left dangling.
 */
export async function withResponseDeadline<T>(
  work: () => Promise<T>,
  budgetMs: number,
  onExpire: (elapsedMs: number) => T,
): Promise<T> {
  const started = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const settled: Promise<Outcome<T>> = Promise.resolve()
    .then(work)
    .then((value): Outcome<T> => ({ kind: "settled", value }));
  // Detach the losing branch: after the deadline answers, this promise's rejection has no owner.
  settled.catch(() => {});
  const expiry = new Promise<Outcome<T>>((resolve) => {
    timer = setTimeout(() => resolve({ kind: "expired" }), budgetMs);
  });
  // try/finally, not .finally(): the timer is acquired and cleared in this function's own scope, so
  // the cleanup cannot outlive the deadline and a lifecycle guard can pair the two by binding.
  try {
    const outcome = await Promise.race([settled, expiry]);
    if (outcome.kind === "settled") return outcome.value;
    const elapsedMs = Date.now() - started;
    try {
      log.error("RESPONSE_DEADLINE_EXCEEDED", { budgetMs, elapsedMs });
    } catch {
      // Telemetry never changes the response.
    }
    return onExpire(elapsedMs);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
