import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { applySalaryMin, salaryMinOrExpression, salaryMinNormalizedEnabled, salaryMinToUsdYearly } from "../minFilter";
import { STATIC_FX_RATES } from "../fx";
import { ANNUALIZATION_FACTORS } from "../normalize";
import { matchesPostgrestOr, splitTopLevel } from "@/lib/jobs/__tests__/postgrestLogicTree";

/**
 * Evaluate the generated `or` expression against a row, so the test checks behavior, not strings.
 *
 * Row 670 (2 Jan 2027): this used to read a branch with `slice(4, -1).split(",")` - exactly three comma-separated
 * parts. That reader cannot see inside a nested group, so the grouped expression this row introduced would have been
 * mis-read by every cell in this file. It now uses the same PostgREST logic-tree evaluator the route tests use, which
 * splits only at the top level and applies SQL three-valued NULL semantics. No cell's meaning changes: the row shapes
 * and thresholds below are the ones they always were.
 */
function matches(expr: string, row: { currency: string | null; salary_period: string | null; salary_min: number }) {
  return matchesPostgrestOr(expr, row);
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

/**
 * Row 670: the floor expression is grouped, not expanded. USD and yearly each stand for two stored forms; the old text
 * wrote the product of them, four branches for one comparison. These cells pin the size and, more importantly, that the
 * grouped text answers every row exactly as the expanded text did.
 */
describe("the floor expression is grouped, not expanded (row 670)", () => {
  // The pre-670 text, kept here as the reference to compare against.
  const oldExpr = (() => {
    const branches: string[] = [];
    for (const [cur, rate] of Object.entries(STATIC_FX_RATES)) {
      for (const period of ["yearly", "monthly", "hourly"] as const) {
        const threshold = Math.ceil(((50000 * rate) / ANNUALIZATION_FACTORS[period].factor) * 100 - 1e-9) / 100;
        const curCond = cur === "USD" ? ["currency.eq.USD", "currency.is.null"] : [`currency.eq.${cur}`];
        const perCond = period === "yearly" ? ["salary_period.eq.yearly", "salary_period.is.null"] : [`salary_period.eq.${period}`];
        for (const c of curCond) for (const p of perCond) branches.push(`and(${c},${p},salary_min.gte.${threshold})`);
      }
    }
    return branches.join(",");
  })();

  it("one comparison for each currency and period", () => {
    expect(splitTopLevel(expr).length, "ten currencies x three periods, one branch each").toBe(30);
    expect(splitTopLevel(oldExpr).length, "the text this replaced wrote 44").toBe(44);
  });

  it("the grouped form gives the same answer as the expanded form, row for row", () => {
    const rows: Array<{ currency: string | null; salary_period: string | null; salary_min: number }> = [];
    for (const currency of [...Object.keys(STATIC_FX_RATES), null, "JPY"]) {
      for (const salary_period of ["yearly", "monthly", "hourly", null]) {
        for (const salary_min of [0, 50000, 1_200_000, 5_000_000, 99_000_000]) {
          rows.push({ currency, salary_period, salary_min });
        }
      }
    }
    expect(rows.length).toBe(240);
    const differing = rows.filter((r) => matchesPostgrestOr(expr, r) !== matchesPostgrestOr(oldExpr, r));
    expect(differing, "no row answers differently under the grouped text").toEqual([]);
  });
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

// The floor a reader actually sets is not $50k: the owner's own is INR 12,00,000 a year. These cases run at that
// floor, because the boundary is the whole question - INR 12L lands exactly on the converted threshold, so whether
// it passes depends on the `gte` and on roundUp2, and nothing above tests either.
const inr12l = salaryMinOrExpression(salaryMinToUsdYearly(1_200_000, "INR"));

describe("the INR 12L floor, the floor a reader actually sets", () => {
  it("INR 12L a year is USD 14,285.71, and the threshold it produces is exactly 12,00,000", () => {
    expect(salaryMinToUsdYearly(1_200_000, "INR")).toBeCloseTo(14285.71, 1);
    expect(inr12l).toContain("and(currency.eq.INR,salary_period.eq.yearly,salary_min.gte.1200000)");
  });
  it("INR yearly at the boundary passes, one rupee below fails", () => {
    expect(matches(inr12l, { currency: "INR", salary_period: "yearly", salary_min: 1_200_000 })).toBe(true);
    expect(matches(inr12l, { currency: "INR", salary_period: "yearly", salary_min: 1_199_999 })).toBe(false);
  });
  it("INR monthly: 1,00,000 a month passes (12L a year), 99,999 fails", () => {
    expect(matches(inr12l, { currency: "INR", salary_period: "monthly", salary_min: 100_000 })).toBe(true);
    expect(matches(inr12l, { currency: "INR", salary_period: "monthly", salary_min: 99_999 })).toBe(false);
  });
  it("USD yearly: 14,285.72 passes, 14,285.71 fails", () => {
    expect(matches(inr12l, { currency: "USD", salary_period: "yearly", salary_min: 14285.72 })).toBe(true);
    expect(matches(inr12l, { currency: "USD", salary_period: "yearly", salary_min: 14285.71 })).toBe(false);
  });
  it("USD monthly: 1,190.48 passes, 1,190.47 fails", () => {
    expect(matches(inr12l, { currency: "USD", salary_period: "monthly", salary_min: 1190.48 })).toBe(true);
    expect(matches(inr12l, { currency: "USD", salary_period: "monthly", salary_min: 1190.47 })).toBe(false);
  });
  it("USD hourly: 6.87/h passes (14,289/yr), 6.86 fails", () => {
    expect(matches(inr12l, { currency: "USD", salary_period: "hourly", salary_min: 6.87 })).toBe(true);
    expect(matches(inr12l, { currency: "USD", salary_period: "hourly", salary_min: 6.86 })).toBe(false);
  });
  it("EUR yearly: 13,142.86 passes, 13,142.85 fails", () => {
    expect(matches(inr12l, { currency: "EUR", salary_period: "yearly", salary_min: 13142.86 })).toBe(true);
    expect(matches(inr12l, { currency: "EUR", salary_period: "yearly", salary_min: 13142.85 })).toBe(false);
  });
  it("a currency without a static rate is excluded at this floor too, however large the number", () => {
    expect(matches(inr12l, { currency: "PLN", salary_period: "yearly", salary_min: 5_000_000 })).toBe(false);
    expect(matches(inr12l, { currency: "JPY", salary_period: "yearly", salary_min: 99_000_000 })).toBe(false);
  });
  it("null currency and period still read as USD yearly at this floor", () => {
    expect(matches(inr12l, { currency: null, salary_period: null, salary_min: 14286 })).toBe(true);
    expect(matches(inr12l, { currency: null, salary_period: null, salary_min: 14285 })).toBe(false);
  });
});
