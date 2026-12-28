/**
 * The plan-eligibility route's rate limit, in a module of its own (28 Dec 2026).
 *
 * Same defect and same fix as the order route (`orderRateLimit.ts`, main's card of the same day): the strict limiter
 * took the shared 250 ms budget with no fallback, so a store that could not answer refused a reader on the pricing page
 * - the page that decides what they may buy - before any plan was read. `check_rate_limit` misses that budget on every
 * sample we have.
 *
 * It is a sibling module rather than a shared factory because the order route's copy is in flight; folding the two into
 * one factory is a follow-up once both have landed, and the shapes are deliberately identical so that fold is a move,
 * not a rewrite.
 */
import { AI_LIMIT_RPC_TIMEOUT_MS_DEFAULT, checkRateLimit, getRuntimeEnv } from "@/lib/ai/serviceHandler";

/** The numbers this route enforces, shared by the store call and its fallback so the two cannot disagree. */
export const PLAN_ELIGIBILITY_LIMIT = { maxRequests: 30, windowSeconds: 60 } as const;

/** The per-isolate counter used only while the shared store cannot answer. Same window, same ceiling. */
const planEligibilityRateLimitStore = new Map<string, { count: number; resetAt: number }>();

/** Test seam: the fallback counter is per isolate, so a suite that asserts on it needs a clean one. */
export function _resetPlanEligibilityRateLimitStore(): void {
  planEligibilityRateLimitStore.clear();
}

/** How long this route waits for the shared limiter: the AI path's 2000 ms, overridable per deployment. */
export function planEligibilityLimitRpcTimeoutMs(env?: Record<string, any>): number {
  const raw = Number(
    getRuntimeEnv("PLAN_ELIGIBILITY_LIMIT_RPC_TIMEOUT_MS", env) ?? getRuntimeEnv("AI_LIMIT_RPC_TIMEOUT_MS", env)
  );
  return Number.isFinite(raw) && raw > 0 ? raw : AI_LIMIT_RPC_TIMEOUT_MS_DEFAULT;
}

/** The options the route hands the strict limiter. Exported so its cells assert the object the route passes. */
export function planEligibilityRateLimitOptions(env: Record<string, any> | undefined, key: string) {
  return {
    env,
    // While the store cannot answer, this isolate's own counter decides, at the same window and ceiling.
    onStoreUnavailable: "use_local_counter" as const,
    localCounter: () =>
      checkRateLimit(key, planEligibilityRateLimitStore, PLAN_ELIGIBILITY_LIMIT.maxRequests, PLAN_ELIGIBILITY_LIMIT.windowSeconds * 1000),
    timeoutMs: planEligibilityLimitRpcTimeoutMs(env),
  };
}
