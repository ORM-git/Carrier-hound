/**
 * The onboarding resume route's three rate limits, in a module of its own (28 Dec 2026).
 *
 * Same defect as the billing routes (`orderRateLimit.ts`, `planEligibilityRateLimit.ts`) and one lie on top of it: all
 * three calls were strict with no budget and no fallback, and `decideUploadAdmission` reads a counter's `allowed` as
 * the account's own ceiling. So a store that could not answer had a first-ever upload answered 429 "Too many uploads.
 * Please try again later." - a reader told they upload too much on their first file, by an outage they cannot see.
 *
 * They live here rather than beside the handler because Next.js fails the BUILD on an arbitrary export from `route.ts`.
 */
import { AI_LIMIT_RPC_TIMEOUT_MS_DEFAULT, checkRateLimit, getRuntimeEnv } from "@/lib/ai/serviceHandler";

/** The numbers, shared by each store call and its fallback so the two cannot disagree. */
export const UPLOAD_LIMITS = {
  user: { maxRequests: 10, windowSeconds: 3600 },
  ip: { maxRequests: 30, windowSeconds: 3600 },
  ipFirst: { maxRequests: 60, windowSeconds: 3600 },
} as const;

export type UploadLimitKind = keyof typeof UPLOAD_LIMITS;

/** The per-isolate counters used only while the shared store cannot answer. Same window, same ceiling. */
const stores: Record<UploadLimitKind, Map<string, { count: number; resetAt: number }>> = {
  user: new Map(),
  ip: new Map(),
  ipFirst: new Map(),
};

/** Test seam: the fallback counters are per isolate, so a suite that asserts on them needs clean ones. */
export function _resetUploadRateLimitStores(): void {
  for (const kind of Object.keys(stores) as UploadLimitKind[]) stores[kind].clear();
}

/** How long this route waits for the shared limiter: the AI path's 2000 ms, overridable per deployment. */
export function uploadLimitRpcTimeoutMs(env?: Record<string, any>): number {
  const raw = Number(
    getRuntimeEnv("UPLOAD_LIMIT_RPC_TIMEOUT_MS", env) ?? getRuntimeEnv("AI_LIMIT_RPC_TIMEOUT_MS", env)
  );
  return Number.isFinite(raw) && raw > 0 ? raw : AI_LIMIT_RPC_TIMEOUT_MS_DEFAULT;
}

/** The options the route hands the strict limiter for one of its three limits. */
export function uploadRateLimitOptions(env: Record<string, any> | undefined, kind: UploadLimitKind, key: string) {
  const limit = UPLOAD_LIMITS[kind];
  return {
    env,
    // While the store cannot answer, this isolate's own counter decides, at the same window and ceiling - so the
    // reader's first upload is not refused by an outage, and an abusive one is still refused.
    onStoreUnavailable: "use_local_counter" as const,
    localCounter: () => checkRateLimit(key, stores[kind], limit.maxRequests, limit.windowSeconds * 1000),
    timeoutMs: uploadLimitRpcTimeoutMs(env),
  };
}
