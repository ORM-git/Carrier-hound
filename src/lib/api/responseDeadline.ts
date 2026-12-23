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
 * The rule for anyone adding a stage: per-stage budgets bound each read, one wall-clock deadline bounds the
 * request, and the second is what the user experiences. Adding a stage budget does not make the total safe.
 */
export const DEFAULT_RESPONSE_DEADLINE_MS = 6500;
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

/**
 * The signed-in pre-scan's own budget (24 Dec): entitlement, the preferences row and the resume profile, the three reads
 * that run before the search itself and that had no budget of their own.
 *
 * They are what makes a signed-in page slow in the first place - the fixed per-reader cost measured at 1853-2704ms - and
 * on a slow-database minute they are what pushes the request past its deadline, where the whole page is lost to a 503
 * that has nothing to show. 1500 bounds the group: inside it, a read that has not come back is skipped, its safe default
 * is used, and the answer names which one was skipped so the page can say so.
 *
 * The resume gets one retry outside this number (see PRESCAN_RESUME_RETRY_MS), because a missing resume costs the reader
 * every score on the page. So the pre-scan's worst case is 1500 + 500, not 1500.
 */
export const PRESCAN_BUDGET_MS = 1500;

/**
 * One inline retry for the resume read alone, past the pre-scan budget. It is the one pre-scan read whose absence the
 * reader sees on every card, so it is worth a bounded second attempt rather than being given up on at the first miss.
 * The retry never runs twice: one attempt, then the page says the score is missing.
 */
export const PRESCAN_RESUME_RETRY_MS = 500;

/** Below this a windowed scan cannot do useful work, so a nearly-expired request keeps a floor and lets the wrapper answer. */
export const SEARCH_WINDOWED_MIN_BUDGET_MS = 400;

/**
 * The windowed search branch's budget: the configured budget, or whatever is left before the request deadline once the
 * ladder floor and the send are held back - whichever is smaller. With the production numbers (configured 8000,
 * deadline 6500) that is 6500 - 3100 = 3400ms, so the budget expires at 3.4s, the floor gets its 2.4s, the send gets
 * its 0.7s, and the request still lands inside the deadline. 3400 still covers the slowest measured single read
 * (1818ms, San Francisco) plus most of a second one, so the floor did not cost a city its page.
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

/** An unset, empty or unparsable override keeps the default: a bad env value must not remove the bound. */
export function resolveResponseDeadlineMs(raw: string | undefined | null): number {
  const parsed = Number.parseInt(raw ?? "", 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_RESPONSE_DEADLINE_MS;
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
