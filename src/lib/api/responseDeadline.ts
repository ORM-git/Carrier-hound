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

/** An unset, empty or unparsable override keeps the default: a bad env value must not remove the bound. */
export function resolveResponseDeadlineMs(raw: string | undefined | null): number {
  const parsed = Number.parseInt(raw ?? "", 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_RESPONSE_DEADLINE_MS;
  return Math.max(MIN_RESPONSE_DEADLINE_MS, parsed);
}

type Outcome<T> = { kind: "settled"; value: T } | { kind: "expired" };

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
