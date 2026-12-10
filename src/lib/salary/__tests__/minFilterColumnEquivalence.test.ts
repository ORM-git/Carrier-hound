import { describe, it, expect } from "vitest";
import { salaryMinOrExpression, applySalaryMin, salaryMinColumnThreshold, SALARY_MIN_COLUMN } from "../minFilter";
import { STATIC_FX_RATES } from "../fx";
import { ANNUALIZATION_FACTORS } from "../normalize";

// Old predicate: evaluate the generated or() against a row (salary_min in cents, exact integers).
function oldMatches(expr: string, cur: string | null, per: string | null, cents: number) {
  return (expr.match(/and\([^)]*\)/g) as string[]).some((b) => {
    const [c, p, m] = b.slice(4, -1).split(",");
    const okC = c === "currency.is.null" ? cur === null : cur === c.replace("currency.eq.", "");
    const okP = p === "salary_period.is.null" ? per === null : per === p.replace("salary_period.eq.", "");
    return okC && okP && cents >= Math.round(Number(m.replace("salary_min.gte.", "")) * 100);
  });
}
// New predicate: salary_min * factor / rate >= T, in exact integer arithmetic.
// salary_min = cents/100, rate = rate100/100.
function newMatches(cur: string | null, per: string | null, cents: number, T: number) {
  const rate = STATIC_FX_RATES[(cur ?? "USD").toUpperCase()];
  if (rate === undefined) return false; // unknown currency: null column, matches nothing
  const factor = ANNUALIZATION_FACTORS[((per ?? "yearly") as "yearly" | "monthly" | "hourly")].factor;
  // threshold as sent (floored to 6 decimals), scaled by 1e6: cents * factor * 1e10 >= Tsent * 1e6 * rate100 * 1e4.
  return BigInt(cents) * BigInt(factor) * BigInt(10000000000) >= BigInt(Math.round(salaryMinColumnThreshold(T) * 1e6)) * BigInt(Math.round(rate * 100)) * BigInt(10000);
}

describe("single-column min-salary predicate matches the or() on every currency x period", () => {
  it("static rates have two decimals at most and factors are integers (the exactness premise)", () => {
    for (const r of Object.values(STATIC_FX_RATES)) expect(Math.abs(r * 100 - Math.round(r * 100))).toBeLessThan(1e-9);
    for (const p of ["yearly", "monthly", "hourly"] as const) expect(Number.isInteger(ANNUALIZATION_FACTORS[p].factor)).toBe(true);
  });

  it("same rows for every pair, thresholds and values on the cent lattice around each branch threshold", () => {
    const currencies: (string | null)[] = [...Object.keys(STATIC_FX_RATES), null, "JPY"];
    const periods: (string | null)[] = ["yearly", "monthly", "hourly", null];
    const thresholds = [1, 1000, 25000, 40000, 50000, 60000, 75000, 99999, 120000, 150000, 200000, 250000, 300000, 20000 / 84 * 100 / 100];
    const mismatches: string[] = [];
    let checked = 0;
    for (const T of thresholds) {
      const expr = salaryMinOrExpression(T);
      for (const cur of currencies) for (const per of periods) {
        const rate = STATIC_FX_RATES[(cur ?? "USD").toUpperCase()] ?? 1;
        const factor = ANNUALIZATION_FACTORS[((per ?? "yearly") as "yearly" | "monthly" | "hourly")].factor;
        const centre = Math.round(((T * rate) / factor) * 100);
        for (let d = -6; d <= 6; d++) {
          const cents = centre + d;
          if (cents < 0) continue;
          checked++;
          if (oldMatches(expr, cur, per, cents) !== newMatches(cur, per, cents, T)) mismatches.push(`T=${T} ${cur}/${per} cents=${cents}`);
        }
      }
    }
    expect(checked).toBeGreaterThan(3000);
    expect(mismatches).toEqual([]);
  });

  it("flag off keeps the or(); flag on is one gte on the generated column", () => {
    const calls: string[] = [];
    const q: any = { not: () => q, or: (e: string) => (calls.push("or"), q), gte: (c: string) => (calls.push("gte:" + c), q) };
    applySalaryMin(q, 50000, true, false);
    applySalaryMin(q, 50000, true, true);
    expect(calls).toEqual(["or", "gte:" + SALARY_MIN_COLUMN]);
  });
});
