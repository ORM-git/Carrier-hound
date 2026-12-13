import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { applySalaryMin, salaryMinOrExpression, salaryMinNormalizedEnabled } from "../minFilter";

// Evaluate the generated `or` expression against a row, so the test checks behavior, not strings.
function matches(expr: string, row: { currency: string | null; salary_period: string | null; salary_min: number }) {
  const branches = expr.match(/and\([^)]*\)/g)!;
  return branches.some((b) => {
    const [c, p, m] = b.slice(4, -1).split(",");
    const okC = c === "currency.is.null" ? row.currency === null : row.currency === c.replace("currency.eq.", "");
    const okP = p === "salary_period.is.null" ? row.salary_period === null : row.salary_period === p.replace("salary_period.eq.", "");
    return okC && okP && row.salary_min >= Number(m.replace("salary_min.gte.", ""));
  });
}
const expr = salaryMinOrExpression(50000);

describe("min salary normalization ($50k+ means USD per year)", () => {
  it("INR 12L/yr does not pass (about USD 14k)", () => expect(matches(expr, { currency: "INR", salary_period: "yearly", salary_min: 1_200_000 })).toBe(false));
  it("INR 50L/yr passes (about USD 60k)", () => expect(matches(expr, { currency: "INR", salary_period: "yearly", salary_min: 5_000_000 })).toBe(true));
  it("USD 4k/month does not pass (48k), USD 5k/month passes (60k)", () => {
    expect(matches(expr, { currency: "USD", salary_period: "monthly", salary_min: 4000 })).toBe(false);
    expect(matches(expr, { currency: "USD", salary_period: "monthly", salary_min: 5000 })).toBe(true);
  });
  it("USD hourly: 20/h (41.6k) fails, 30/h (62.4k) passes", () => {
    expect(matches(expr, { currency: "USD", salary_period: "hourly", salary_min: 20 })).toBe(false);
    expect(matches(expr, { currency: "USD", salary_period: "hourly", salary_min: 30 })).toBe(true);
  });
  it("USD yearly at the boundary passes, below fails; null currency/period act as USD yearly", () => {
    expect(matches(expr, { currency: "USD", salary_period: "yearly", salary_min: 50000 })).toBe(true);
    expect(matches(expr, { currency: "USD", salary_period: "yearly", salary_min: 49999 })).toBe(false);
    expect(matches(expr, { currency: null, salary_period: null, salary_min: 60000 })).toBe(true);
  });
  it("EUR (0.92/USD): EUR 46k/yr passes, 45k fails", () => {
    expect(matches(expr, { currency: "EUR", salary_period: "yearly", salary_min: 46000 })).toBe(true);
    expect(matches(expr, { currency: "EUR", salary_period: "yearly", salary_min: 45000 })).toBe(false);
  });
  it("a currency without a rate matches nothing", () => expect(matches(expr, { currency: "JPY", salary_period: "yearly", salary_min: 99_000_000 })).toBe(false));
});

describe("applySalaryMin flag behavior", () => {
  const rec = () => { const calls: any[] = []; const q: any = new Proxy({}, { get: (_t, k) => (...a: any[]) => { calls.push([k, ...a]); return q; } }); return { q, calls }; };
  it("OFF: the comparability group plus one or() that keeps unknown salaries and applies the floor", () => {
    const { q, calls } = rec();
    applySalaryMin(q, 50000, false);
    expect(calls).toEqual([
      ["or", "salary_period_inferred.is.null,salary_period_inferred.eq.false"],
      ["or", "salary_min.is.null,salary_min.gte.50000"],
    ]);
  });
  it("ON: the same comparability group plus the converted branches", () => {
    const { q, calls } = rec();
    applySalaryMin(q, 50000, true);
    expect(calls.map((c) => c[0])).toEqual(["or", "or"]);
    expect(String(calls[1][1]).startsWith("salary_min.is.null,and(")).toBe(true);
  });
  // Both directions, because only the pair proves the filter still filters: a null salary is unknown, not too low,
  // and a stated salary below the floor must still be excluded.
  it("a job with no salary recorded is returned by a minSalary filter", () => {
    const { q, calls } = rec();
    applySalaryMin(q, 50000, false);
    const expr = String(calls[1][1]);
    expect(expr.split(",")).toContain("salary_min.is.null");
    const normalized = rec();
    applySalaryMin(normalized.q, 50000, true);
    expect(String(normalized.calls[1][1]).split(",")).toContain("salary_min.is.null");
  });
  it("a job whose salary is stated but below the floor is still excluded", () => {
    const { q, calls } = rec();
    applySalaryMin(q, 50000, false);
    const expr = String(calls[1][1]);
    const floor = Number(expr.match(/salary_min\.gte\.(\d+)/)![1]);
    expect(floor).toBe(50000);
    expect(49000 >= floor).toBe(false);
    expect(60000 >= floor).toBe(true);
    // The null branch is an OR, never a replacement for the floor: the expression must carry both.
    expect(expr).toContain("salary_min.is.null");
    expect(expr).toContain("salary_min.gte.");
  });
  it("flag is strict true", () => { expect(salaryMinNormalizedEnabled("true")).toBe(true); expect(salaryMinNormalizedEnabled("1")).toBe(false); expect(salaryMinNormalizedEnabled(undefined)).toBe(false); });
  it("both routes use the helper and not the raw comparison", () => {
    for (const f of ["search", "recommended"]) {
      const s = readFileSync(`src/app/api/jobs/${f}/route.ts`, "utf8");
      expect(s).toContain("applySalaryMin(query,");
      expect(s).not.toContain('.gte("salary_min", minVal)');
    }
    // The feed's salary minimum carries the currency it was entered in, so it is converted before it is applied.
    expect(readFileSync("src/app/api/jobs/search/route.ts", "utf8")).toContain("applySalaryMin(query, minUsdYearly,");
  });
});
