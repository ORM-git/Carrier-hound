import { getRuntimeEnv } from "@/lib/ai/serviceHandler";

/**
 * The budget for one prepool read on the feed routes.
 *
 * 18 Dec: this expression lived in two routes as two copies - the feed's entitlement read and /api/jobs/pro's -
 * which is the shape that drifts: they were equal by coincidence, not by construction, and they already disagreed
 * about whether to pass `cfEnv`, so wherever the Cloudflare binding carries the value the two routes read different
 * budgets. One reader, imported by both, is the only version where "one number governs both" is true.
 *
 * 1500ms is about six times typical auth latency and two and a half times the slowest observed; the 200ms floor
 * stops a misconfigured env from making every read time out.
 */
export function prepoolReadBudgetMs(cfEnv?: Record<string, any> | null): number {
  return Math.max(200, parseInt(getRuntimeEnv("RECOMMENDED_PREPOOL_BUDGET_MS", cfEnv) || "1500", 10) || 1500);
}
