import { createLogger } from "@/lib/observability/logger";
import { ROUTE_BUDGETS } from "@/config/routeBudgets";
import { isFlagEnabled } from "@/lib/flags/flags";

const log = createLogger({ context: { module: "api/routeBudget" } });

/**
 * Per-route API response time budgets (audit BE #64).
 *
 * Defines initial per-route SLOs and a small timing wrapper that logs a
 * structured ROUTE_BUDGET_EXCEEDED event when a route exceeds its budget.
 * Budgets are tracking thresholds for observability, never request limits:
 * exceeding one changes nothing about the response.
 *
 * The numbers are starting budgets by route class, to be tuned against real
 * latency data once it is being collected - before this, route-level latency
 * was not tracked at all and a slow endpoint was only noticed via complaints.
 */

/** Budgets in ms, from the one config file (src/config/routeBudgets.ts, each with its source). */
export const ROUTE_TIME_BUDGETS_MS: Record<string, number> = Object.fromEntries(
  Object.entries(ROUTE_BUDGETS).map(([route, b]) => [route, b.budgetMs])
);

/** Fallback budget for instrumented routes without an explicit entry. */
export const DEFAULT_ROUTE_BUDGET_MS = 5000;

export function getRouteBudgetMs(route: string): number {
  return ROUTE_TIME_BUDGETS_MS[route] ?? DEFAULT_ROUTE_BUDGET_MS;
}

/**
 * Times fn() and warns when the route exceeds its budget. Returns fn()'s
 * result unchanged and never throws for a breach.
 */
export async function measureRouteBudget<T>(route: string, fn: () => Promise<T>): Promise<T> {
  const start = Date.now();
  try {
    return await fn();
  } finally {
    try {
      const durationMs = Date.now() - start;
      const budgetMs = getRouteBudgetMs(route);
      if (durationMs > budgetMs) {
        log.warn("ROUTE_BUDGET_EXCEEDED", {
          event: "ROUTE_BUDGET_EXCEEDED",
          route,
          budgetMs,
          durationMs,
        });
      }
    } catch {
      // Never allow budget logging to fail or mask the route response.
    }
  }
}

export const ROUTE_BUDGET_SPANS_FLAG = "ROUTE_BUDGET_SPANS_ENABLED";

/**
 * Row 45: every route budget wrapper for job detail, onboarding save, account status AND (owner, 4 Dec) the earlier
 * search, stats and ticker wrappers, behind ROUTE_BUDGET_SPANS_ENABLED (OFF). With the flag OFF those three no longer
 * report ROUTE_BUDGET_EXCEEDED: the owner sets the flag ON together with the deploy.
 * OFF: returns fn() itself (no timing, no log). ON: measureRouteBudget. Either way the result or the thrown error
 * is passed through unchanged.
 */
export function measureRouteBudgetWhenEnabled<T>(route: string, fn: () => Promise<T>, env: Record<string, string | undefined> = process.env): Promise<T> {
  return isFlagEnabled(ROUTE_BUDGET_SPANS_FLAG, env) ? measureRouteBudget(route, fn) : fn();
}
