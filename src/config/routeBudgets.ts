/**
 * Row 45: the one place route time budgets live, each with its source. Budgets are log thresholds
 * (ROUTE_BUDGET_EXCEEDED), never request limits. No route has measured latency yet: docs/capacity-headroom.md tracks
 * provider limits, not route latency. Every value below is a starting budget until real p95 data replaces it.
 */
export interface RouteBudget { budgetMs: number; source: string }

export const ROUTE_BUDGETS: Record<string, RouteBudget> = {
  "/api/ai": { budgetMs: 30000, source: "audit BE #64 starting budget (AI generation class; provider latency dominates)" },
  "/api/early-access": { budgetMs: 3000, source: "audit BE #64 starting budget (public write class)" },
  "/api/jobs/search": { budgetMs: 2000, source: "audit BE #64 starting budget (public jobs-table read class)" },
  "/api/jobs/recommended": { budgetMs: 3000, source: "#957 PROPOSED (search class + matching/scoring)" },
  "/api/stats": { budgetMs: 1000, source: "audit BE #64 starting budget (cheap public read class)" },
  "/api/ticker": { budgetMs: 1000, source: "audit BE #64 starting budget (cheap public read class)" },
  "/api/jobs/pro": { budgetMs: 2000, source: "row 45 PROPOSED: same class as /api/jobs/search (jobs read + company profile); unmeasured" },
  "/api/onboarding": { budgetMs: 3000, source: "row 45 PROPOSED: same class as /api/early-access (authenticated write); unmeasured" },
  "/api/account/status": { budgetMs: 1000, source: "row 45 PROPOSED: same class as /api/stats (one small authenticated read); unmeasured" },
};
