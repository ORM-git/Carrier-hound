import fs from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getRouteBudgetMs, ROUTE_TIME_BUDGETS_MS } from "@/lib/api/routeBudget";

// The wrappers are the thing under test, so they are the thing that is observed. A previous version of this file
// asserted the handler's SIGNATURE by grepping the source, which fails whenever the signature changes and passes
// whenever the text does - it was testing the text, not the wiring.
const spanCalls: string[] = [];
const budgetCalls: string[] = [];
vi.mock("@/lib/monitoring/tracing", async () => {
  const actual = await vi.importActual<typeof import("@/lib/monitoring/tracing")>("@/lib/monitoring/tracing");
  return {
    ...actual,
    withRouteSpan: (route: string, _req: Request, fn: () => any) => {
      spanCalls.push(route);
      return fn();
    },
  };
});
vi.mock("@/lib/api/routeBudget", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api/routeBudget")>("@/lib/api/routeBudget");
  return {
    ...actual,
    measureRouteBudget: (route: string, fn: () => any) => {
      budgetCalls.push(route);
      return fn();
    },
  };
});
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

// This file is about the wiring, not the data path. With no database here the handler would otherwise reach for a
// real network path, and in CI that await never settled before vitest's 5s per-test limit - the test timed out
// rather than failing, which tells a reader nothing. A fetch that rejects at once gives the handler the failure it
// already handles, so the assertions are about the wrappers and the run is deterministic.
beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new Error("no network in the route-wiring test"))));
});
afterEach(() => {
  vi.unstubAllGlobals();
});

// Rows 45/74: the recommended route carries the same route-level timing wrapper
// (span + time budget) the search route already had, closing the inspected-source gap.
describe("rows 45/74 recommended route timing wrapper (offline)", () => {
  const route = fs.readFileSync("src/app/api/jobs/recommended/route.ts", "utf8");

  it("runs the handler inside withRouteSpan and measureRouteBudget, observed rather than grepped", async () => {
    spanCalls.length = 0;
    budgetCalls.length = 0;
    const { GET } = await import("@/app/api/jobs/recommended/route");
    // The request itself may fail deep inside the handler (no database here); what this pins is that it got there
    // THROUGH both wrappers, which is the wiring rows 45/74 are about.
    const res = await GET(new Request("http://localhost/api/jobs/recommended?page=1&pageSize=5"));
    expect(res).toBeInstanceOf(Response);
    expect(spanCalls).toContain("/api/jobs/recommended");
    expect(budgetCalls).toContain("/api/jobs/recommended");
    // The deadline wrapper is what makes a stalled request answerable, so it has to be on this path too.
    expect(route).toContain("withResponseDeadline<");
    // 15s, and the reason is the route rather than the test being slow: the handler runs under
    // withResponseDeadline, whose default is DEFAULT_RESPONSE_DEADLINE_MS = 6500ms. On a slow CI box the handler does
    // not finish fast, so the route answers at its own deadline - 6.5s - which is above vitest's 5s per-test default,
    // and the run reports a timeout instead of the assertion it would have passed. The budget here has to sit above
    // the route's own bound or the test is measuring the wrong clock.
  }, 15000);

  it("has an explicit time budget entry instead of the 5s fallback", () => {
    expect(ROUTE_TIME_BUDGETS_MS["/api/jobs/recommended"]).toBe(3000);
    expect(getRouteBudgetMs("/api/jobs/recommended")).toBe(3000);
  });

  it("the search route keeps both wrappers", () => {
    const search = fs.readFileSync("src/app/api/jobs/search/route.ts", "utf8");
    expect(search).toContain('withRouteSpan("/api/jobs/search", req, () =>');
    // The handler now also receives the request's timing object, so the search route can publish the app/db
    // Server-Timing split (15 Dec). That is an argument, not a wrapper: the call is still the handler run inside
    // measureRouteBudget, which is what this pins. Matched loosely on the argument list only, so adding or removing
    // what the handler is handed does not read as the wrapper being removed.
    // Since the stored-page re-entry (24 Dec) the callback is an async arrow that runs the handler once and, when the
    // answer says it re-entered, again with the stored rows. The wrapper is unchanged; the arrow's shape is not the
    // claim. What this pins is that the handler still runs INSIDE measureRouteBudget for this route.
    const budgetAt = search.indexOf('measureRouteBudget("/api/jobs/search"');
    expect(budgetAt).toBeGreaterThan(-1);
    expect(search.slice(budgetAt, budgetAt + 400)).toMatch(/runHandler\(|getHandler\(req/);
    // and the alias still runs the real handler, so the assertion above cannot pass on a renamed empty stub.
    expect(search).toMatch(/const runHandler = \([^)]*\) =>\s*getHandler\(req,/);
  });
});
