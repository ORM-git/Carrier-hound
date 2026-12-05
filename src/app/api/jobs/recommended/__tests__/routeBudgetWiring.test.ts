import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { getRouteBudgetMs, ROUTE_TIME_BUDGETS_MS } from "@/lib/api/routeBudget";

// Rows 45/74: the recommended route carries the same route-level timing wrapper
// (span + time budget) the search route already had, closing the inspected-source gap.
describe("rows 45/74 recommended route timing wrapper (offline)", () => {
  const route = fs.readFileSync("src/app/api/jobs/recommended/route.ts", "utf8");

  it("wraps the handler in withRouteSpan + measureRouteBudget like /api/jobs/search", () => {
    expect(route).toContain('withRouteSpan("/api/jobs/recommended", req, () =>');
    expect(route).toContain('measureRouteBudget("/api/jobs/recommended", () => getHandler(req))');
    expect(route).toContain("async function getHandler(req: Request)");
    expect(route).toContain("export async function GET(req: Request)");
  });

  it("has an explicit time budget entry instead of the 5s fallback", () => {
    expect(ROUTE_TIME_BUDGETS_MS["/api/jobs/recommended"]).toBe(3000);
    expect(getRouteBudgetMs("/api/jobs/recommended")).toBe(3000);
  });

  it("the search route wrapper keeps its span; its budget timer is behind ROUTE_BUDGET_SPANS_ENABLED (owner, 4 Dec)", () => {
    const search = fs.readFileSync("src/app/api/jobs/search/route.ts", "utf8");
    expect(search).toContain('withRouteSpan("/api/jobs/search", req, () =>');
    expect(search).toContain('measureRouteBudgetWhenEnabled("/api/jobs/search", () => getHandler(req))');
  });
});
