/**
 * The order route's rate limit, in a module of its own (28 Dec 2026).
 *
 * It lives here rather than beside the handler because Next.js treats `route.ts` as the route contract and fails the
 * BUILD on any export that is not one it knows (`GET`, `POST`, `dynamic`, `runtime`, ...). Unit tests never see that
 * rule: the cells imported the options builder from the route file and passed, and the build went red. Anything this
 * route needs to expose for a cell to read belongs in a module like this one.
 *
 * The limit itself is unchanged: 10 orders a minute per user, the same numbers the shared store enforces, enforced by
 * this isolate's own counter only while the store cannot answer.
 */
import { AI_LIMIT_RPC_TIMEOUT_MS_DEFAULT, checkRateLimit, getRuntimeEnv } from "@/lib/ai/serviceHandler";

/**
 * The numbers this route enforces, in one place: the shared call and the fallback counter must agree, or the fallback
 * would be a different limit than the one it stands in for. Engineering default, not a user-facing policy.
 */
export const ORDER_LIMIT = { maxRequests: 10, windowSeconds: 60 } as const;

/**
 * The per-isolate counter the route falls back to when the shared store cannot answer.
 *
 * Not a relaxation: it enforces the same window and ceiling, keyed by the same string, so a reader who cannot be served
 * by the store is still refused at 10 orders a minute in this isolate. What it removes is the 503 that a slow store
 * used to turn into a broken payment page.
 */
const orderRateLimitStore = new Map<string, { count: number; resetAt: number }>();

/** Test seam: the fallback counter is per isolate, so a suite that asserts on it needs a clean one. */
export function _resetOrderRateLimitStore(): void {
  orderRateLimitStore.clear();
}

/**
 * How long this route waits for the shared limiter before treating it as unavailable.
 *
 * `check_rate_limit` misses its 250 ms budget on every sample we have (`server-timing: ratelimit;dur=250`, 3 of 3 feed
 * requests at 17:03), and a budget smaller than the call it times is what turned /api/ai into a 503 for everyone
 * (d19a20f8d). Same default as that fix - 2000 ms - because it is the same RPC. Overridable per deployment.
 */
export function billingLimitRpcTimeoutMs(env?: Record<string, any>): number {
  const raw = Number(
    getRuntimeEnv("BILLING_LIMIT_RPC_TIMEOUT_MS", env) ?? getRuntimeEnv("AI_LIMIT_RPC_TIMEOUT_MS", env)
  );
  return Number.isFinite(raw) && raw > 0 ? raw : AI_LIMIT_RPC_TIMEOUT_MS_DEFAULT;
}

/**
 * The options the order route hands the strict limiter. A module of its own so the cells assert the object the route
 * actually passes, not a copy of it.
 */
export function orderRateLimitOptions(env: Record<string, any> | undefined, key: string) {
  return {
    env,
    // While the store cannot answer, this isolate's own counter decides at the same window and ceiling. Without this
    // the strict default (fail_closed) answered 503 before any Razorpay order existed.
    onStoreUnavailable: "use_local_counter" as const,
    localCounter: () => checkRateLimit(key, orderRateLimitStore, ORDER_LIMIT.maxRequests, ORDER_LIMIT.windowSeconds * 1000),
    timeoutMs: billingLimitRpcTimeoutMs(env),
  };
}
