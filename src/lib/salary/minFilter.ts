/**
 * Min-salary filter that compares like with like. The filter value is USD per year ("$50k+").
 * Stored rows carry salary_min in their own currency and period, so a raw `salary_min >= 50000` lets
 * INR 12L/yr through and drops USD 4k/month. Flag LOCK-style: SALARY_MIN_NORMALIZED_ENABLED, default OFF.
 *
 * ON: one PostgREST `or` of (currency, period, threshold) branches; each threshold is the USD-yearly value
 * converted into that row's currency and period. Null currency counts as USD and null period as yearly
 * (the column defaults). A currency with no static rate matches nothing (it cannot be compared).
 * Uses STATIC_FX_RATES, never the live cache, so the query is deterministic.
 */
import { STATIC_FX_RATES } from "./fx";
import { ANNUALIZATION_FACTORS } from "./normalize";

export const SALARY_MIN_NORMALIZED_FLAG = "SALARY_MIN_NORMALIZED_ENABLED";
/** Flag SALARY_MIN_COLUMN_ENABLED (default OFF): compare against the generated column salary_min_usd_yearly instead of the or(). Needs the NOT APPLIED migration. */
export const SALARY_MIN_COLUMN_FLAG = "SALARY_MIN_COLUMN_ENABLED";
export const SALARY_MIN_COLUMN = "salary_min_usd_yearly";
export const salaryMinNormalizedEnabled = (v: string | undefined | null): boolean => v === "true";

const STORED_PERIODS = ["yearly", "monthly", "hourly"] as const; // salary_period CHECK constraint values

const roundUp2 = (n: number) => Math.ceil(n * 100 - 1e-9) / 100;

/**
 * The threshold the user actually chose, expressed in USD per year, which is the unit this filter compares in.
 *
 * The Preferences page stores a target salary with its currency (minSalary + salaryCurrency). Only the number used to reach this
 * query, so an INR 20,00,000 target was compared as if it were USD 2,000,000. A missing or unknown currency is treated
 * as USD, which is what the filter did before this existed, so nothing changes for those users.
 */
export function salaryMinToUsdYearly(
  amount: number,
  currency?: string | null,
  rates: Record<string, number> = STATIC_FX_RATES
): number {
  const rate = rates[(currency || "USD").toUpperCase().trim()] ?? 1;
  return rate > 0 ? amount / rate : amount;
}

/** PostgREST `or` expression for "salary_min is at least minUsdYearly USD per year". */
export function salaryMinOrExpression(minUsdYearly: number, rates: Record<string, number> = STATIC_FX_RATES): string {
  const branches: string[] = [];
  for (const [cur, rate] of Object.entries(rates)) {
    for (const period of STORED_PERIODS) {
      const threshold = roundUp2((minUsdYearly * rate) / ANNUALIZATION_FACTORS[period].factor);
      const curCond = cur === "USD" ? ["currency.eq.USD", "currency.is.null"] : [`currency.eq.${cur}`];
      const perCond = period === "yearly" ? ["salary_period.eq.yearly", "salary_period.is.null"] : [`salary_period.eq.${period}`];
      for (const c of curCond) for (const p of perCond) branches.push(`and(${c},${p},salary_min.gte.${threshold})`);
    }
  }
  return branches.join(",");
}

/**
 * The threshold sent to the generated column. The user's number reaches here as amount / rate (a float such as
 * 238.0952380952381 for INR 20,000), and the or() absorbs that with its cent rounding, so a job paying exactly the user's
 * own number matches. The column holds the exact quotient (238.0952380952380952), which is a hair below the float, so
 * comparing against the raw float would drop that job. Flooring to 6 decimals keeps it. The smallest gap between a stored
 * value and a threshold built from whole amounts is 1/8400 USD, so nothing that the or() excludes gets in.
 */
export function salaryMinColumnThreshold(minUsdYearly: number): number {
  return Math.floor(minUsdYearly * 1e6 + 1e-6) / 1e6;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function applySalaryMin(query: any, minVal: number, normalized: boolean, useColumn = false): any {
  // One range predicate on one indexed column (salary_min * period factor / static rate, null when the currency has no static rate).
  if (normalized && useColumn) return query.not("salary_min", "is", null).gte(SALARY_MIN_COLUMN, salaryMinColumnThreshold(minVal));
  if (!normalized) return query.not("salary_min", "is", null).gte("salary_min", minVal);
  return query.not("salary_min", "is", null).or(salaryMinOrExpression(minVal));
}
