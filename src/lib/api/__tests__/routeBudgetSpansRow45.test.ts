import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ROUTE_BUDGETS } from "@/config/routeBudgets";
import { getFlagDefinition } from "@/lib/flags/flags";
import { measureRouteBudget, measureRouteBudgetWhenEnabled, ROUTE_BUDGET_SPANS_FLAG, ROUTE_TIME_BUDGETS_MS } from "../routeBudget";

const ON = { [ROUTE_BUDGET_SPANS_FLAG]: "true" };
afterEach(() => vi.restoreAllMocks());
const warns = () => vi.spyOn(console, "warn").mockImplementation(() => {});

describe("row 45: flag OFF is identical (no timing, no log, same value)", () => {
  for (const env of [{}, { [ROUTE_BUDGET_SPANS_FLAG]: "" }, { [ROUTE_BUDGET_SPANS_FLAG]: "TRUE" }, { [ROUTE_BUDGET_SPANS_FLAG]: "1" }]) {
    it(`OFF ${JSON.stringify(env)}: returns fn()'s own promise, never reads the clock`, async () => {
      const value = new Response("x");
      const p = Promise.resolve(value);
      const now = vi.spyOn(Date, "now");
      const w = warns();
      const out = measureRouteBudgetWhenEnabled("/api/jobs/pro", () => p, env);
      expect(out).toBe(p);
      expect(await out).toBe(value);
      expect(now).not.toHaveBeenCalled();
      expect(w).not.toHaveBeenCalled();
    });
  }
});

describe("row 45: flag ON is log-only", () => {
  it("returns the same value; logs ROUTE_BUDGET_EXCEEDED only over budget", async () => {
    const w = warns();
    let t = 0;
    vi.spyOn(Date, "now").mockImplementation(() => t);
    const value = { ok: true };
    expect(await measureRouteBudgetWhenEnabled("/api/account/status", async () => value, ON)).toBe(value);
    expect(w).not.toHaveBeenCalled();
    await measureRouteBudgetWhenEnabled("/api/account/status", async () => { t += ROUTE_BUDGETS["/api/account/status"].budgetMs + 1; return value; }, ON);
    expect(w).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(w.mock.calls[0][0]))).toMatchObject({ event: "ROUTE_BUDGET_EXCEEDED", route: "/api/account/status", budgetMs: 1000, durationMs: 1001 });
  });
  it("re-throws the very same error, ON and OFF, even when over budget", async () => {
    warns();
    const err = new Error("db down");
    for (const env of [ON, {}]) await expect(measureRouteBudgetWhenEnabled("/api/onboarding", async () => { throw err; }, env)).rejects.toBe(err);
    let t = 0;
    vi.spyOn(Date, "now").mockImplementation(() => t);
    await expect(measureRouteBudget("/api/onboarding", async () => { t += 99_999; throw err; })).rejects.toBe(err);
  });
  it("a failing logger never masks the response or the error", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => { throw new Error("log sink down"); });
    let t = 0;
    vi.spyOn(Date, "now").mockImplementation(() => t);
    expect(await measureRouteBudgetWhenEnabled("/api/jobs/pro", async () => { t += 10_000; return 7; }, ON)).toBe(7);
  });
  it("mutation: a wrapper that swallows errors is caught by the re-throw check", async () => {
    const swallowing = async <T,>(_r: string, fn: () => Promise<T>) => { try { return await fn(); } catch { return undefined as T; } };
    const err = new Error("x");
    const rethrows = async (w: typeof measureRouteBudget) => w("/api/jobs/pro", async () => { throw err; }).then(() => false, (e) => e === err);
    expect(await rethrows(measureRouteBudget)).toBe(true);
    expect(await rethrows(swallowing)).toBe(false);
  });
});

describe("row 45: budgets in one config file, each with its source", () => {
  const SIX = ["/api/jobs/search", "/api/jobs/pro", "/api/stats", "/api/ticker", "/api/onboarding", "/api/account/status"];
  it("every task route has an explicit budget and a non-empty source", () => {
    for (const r of SIX) {
      expect(ROUTE_BUDGETS[r].budgetMs).toBeGreaterThan(0);
      expect(ROUTE_BUDGETS[r].source).toMatch(/\S{3}/);
    }
  });
  it("ROUTE_TIME_BUDGETS_MS is derived from the config and keeps every earlier value", () => {
    expect(ROUTE_TIME_BUDGETS_MS).toEqual(Object.fromEntries(Object.entries(ROUTE_BUDGETS).map(([k, v]) => [k, v.budgetMs])));
    expect(ROUTE_TIME_BUDGETS_MS).toMatchObject({ "/api/ai": 30000, "/api/early-access": 3000, "/api/jobs/search": 2000, "/api/jobs/recommended": 3000, "/api/stats": 1000, "/api/ticker": 1000 });
  });
  it("no other file declares a budget number for a route", () => {
    expect(readFileSync("src/lib/api/routeBudget.ts", "utf8")).not.toMatch(/"\/api\/[a-z/-]+":\s*\d/);
  });
});

describe("row 45: wiring", () => {
  it("flag registered server-side, default OFF", () => {
    expect(getFlagDefinition(ROUTE_BUDGET_SPANS_FLAG)).toMatchObject({ defaultEnabled: false, rule: "strict_true", scope: "server" });
  });
  it("job detail, onboarding save and account status use the flagged wrapper", () => {
    const pin = (f: string, s: string) => expect(readFileSync(f, "utf8")).toContain(s);
    pin("src/app/api/jobs/pro/route.ts", 'return measureRouteBudgetWhenEnabled("/api/jobs/pro", () => getHandler(req));');
    pin("src/app/api/onboarding/route.ts", 'return measureRouteBudgetWhenEnabled("/api/onboarding", () => postHandler(req));');
    pin("src/app/api/account/status/route.ts", 'return measureRouteBudgetWhenEnabled("/api/account/status", () => getHandler(req));');
  });
  it("search, stats and ticker now use the same flagged wrapper (owner, 4 Dec); no route keeps the unflagged one", () => {
    const pin = (f: string, s: string) => expect(readFileSync(f, "utf8")).toContain(s);
    pin("src/app/api/jobs/search/route.ts", 'measureRouteBudgetWhenEnabled("/api/jobs/search", () => getHandler(req))');
    pin("src/app/api/stats/route.ts", 'measureRouteBudgetWhenEnabled("/api/stats", () => getHandler(req))');
    pin("src/app/api/ticker/route.ts", 'return measureRouteBudgetWhenEnabled("/api/ticker", () => getHandler(req));');
    for (const f of ["src/app/api/jobs/search/route.ts", "src/app/api/stats/route.ts", "src/app/api/ticker/route.ts"])
      expect(readFileSync(f, "utf8")).not.toMatch(/measureRouteBudget\(/);
  });
  for (const route of ["/api/jobs/search", "/api/stats", "/api/ticker"]) {
    it(`${route}: OFF returns the handler's own response (no clock, no log); ON returns the same body and logs only over budget`, async () => {
      const w = warns();
      const body = JSON.stringify({ route, jobs: [1, 2] });
      const now = vi.spyOn(Date, "now");
      const off = measureRouteBudgetWhenEnabled(route, async () => new Response(body), {});
      expect(await (await off).text()).toBe(body);
      expect(now).not.toHaveBeenCalled();
      let t = 0;
      now.mockImplementation(() => t);
      const on = await measureRouteBudgetWhenEnabled(route, async () => { t += ROUTE_BUDGETS[route].budgetMs + 1; return new Response(body); }, ON);
      expect(await on.text()).toBe(body);
      expect(w).toHaveBeenCalledTimes(1);
      expect(JSON.parse(String(w.mock.calls[0][0]))).toMatchObject({ event: "ROUTE_BUDGET_EXCEEDED", route, budgetMs: ROUTE_BUDGETS[route].budgetMs });
      const err = new Error(`${route} failed`);
      for (const env of [{}, ON]) await expect(measureRouteBudgetWhenEnabled(route, async () => { throw err; }, env)).rejects.toBe(err);
    });
  }
  it("the three task budgets are final, not proposed", () => {
    for (const r of ["/api/jobs/pro", "/api/onboarding", "/api/account/status"]) {
      expect(ROUTE_BUDGETS[r].source).toMatch(/^row 45 FINAL/);
      expect(ROUTE_BUDGETS[r].source).not.toMatch(/PROPOSED/);
    }
    expect([ROUTE_BUDGETS["/api/jobs/pro"].budgetMs, ROUTE_BUDGETS["/api/onboarding"].budgetMs, ROUTE_BUDGETS["/api/account/status"].budgetMs]).toEqual([2000, 3000, 1000]);
  });
});
