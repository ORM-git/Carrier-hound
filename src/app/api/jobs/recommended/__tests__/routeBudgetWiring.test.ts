import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { getRouteBudgetMs, ROUTE_TIME_BUDGETS_MS } from "@/lib/api/routeBudget";

// Rows 45/74: the recommended route carries the same route-level timing wrapper
// (span + time budget) the search route already had, closing the inspected-source gap.
describe("rows 45/74 recommended route timing wrapper (offline)", () => {
  const route = fs.readFileSync("src/app/api/jobs/recommended/route.ts", "utf8");

  it("wraps the handler in withRouteSpan + measureRouteBudget like /api/jobs/search", () => {
    expect(route).toContain('withRouteSpan("/api/jobs/recommended", req, () =>');
    expect(route).toContain('measureRouteBudget("/api/jobs/recommended", () => {');
    expect(route).toContain("async function getHandler(req: Request");
    expect(route).toContain("export async function GET(req: Request)");
  });

  it("bounds the whole handler with one response deadline, not a per-await timeout", () => {
    // Rows 50/51: any await above the pool watchdog could wait forever, so the bound is one deadline around
    // the whole handler and the expiry answer is the degraded 200 the client already handles.
    expect(route).toContain("withResponseDeadline(");
    expect(route).toContain("() => getHandler(req, timing)");
    expect(route).toContain("RECOMMENDED_DEADLINE_ENV");
    expect(route).toContain('degraded: "deadline"');
  });

  it("has an explicit time budget entry instead of the 5s fallback", () => {
    expect(ROUTE_TIME_BUDGETS_MS["/api/jobs/recommended"]).toBe(3000);
    expect(getRouteBudgetMs("/api/jobs/recommended")).toBe(3000);
  });

  it("the search route wrapper is untouched", () => {
    const search = fs.readFileSync("src/app/api/jobs/search/route.ts", "utf8");
    expect(search).toContain('withRouteSpan("/api/jobs/search", req, () =>');
    expect(search).toContain('measureRouteBudget("/api/jobs/search", () => getHandler(req))');
  });
});
