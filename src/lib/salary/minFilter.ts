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
      /**
       * Row 670 (2 Jan 2027): USD and yearly each stand for two stored forms, and writing them as a product put four
       * branches in the text for one comparison - 44 for the ten currencies and three periods, 2,866 characters on a
       * route that 503s at about six seconds. One nested or() per form says the same thing once: 30 branches, 2,290
       * characters. PostgREST reads a nested or() inside an and() as the same predicate, which is what the cells in
       * minFilter.test.ts check row for row against the old text.
       */
      const curCond = cur === "USD" ? "or(currency.eq.USD,currency.is.null)" : `currency.eq.${cur}`;
      const perCond = period === "yearly" ? "or(salary_period.eq.yearly,salary_period.is.null)" : `salary_period.eq.${period}`;
      branches.push(`and(${curCond},${perCond},salary_min.gte.${threshold})`);
    }
  }
  return branches.join(",");
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
/**
 * A job with no salary recorded is unknown, not too low. 82.5% of active jobs carry no salary_min (111,672 of
 * 638,738 on 11 Dec), so excluding nulls removes most of the population instead of refining it: on the owner's own
 * screen a saved floor turned 825 marketing jobs in India into one card. Unknown rows are kept and simply rank
 * below rows that clear the floor. This is the shape the years and skills filters already use
 * (or(is.null, ...)), so the salary clause was the outlier.
 */
/**
 * A salary whose PERIOD was only inferred is not comparable, so a salary filter excludes it instead of comparing it.
 *
 * Owner decision, 12 Dec ("Bahar nikal doo" - take them out): the filter reads salary_min in the row's own period, so
 * an inferred hourly figure and a stated yearly one were compared as if both were yearly, and a weak currency as if
 * it were a strong one. Excluding the row is the honest answer: the period is a guess, so the comparison is a guess.
 *
 * Deliberately narrower than "no salary": a row with no salary still passes, because unknown is not too low (82.5% of
 * active rows carry no salary_min, and excluding them removed most of the population). Only rows that DO carry a
 * number whose period was guessed are dropped, and salary_period_inferred is null on every row with no salary, so
 * those keep their place.
 */
export const INFERRED_PERIOD_EXCLUSION = "salary_period_inferred.is.null,salary_period_inferred.eq.false";

export function applySalaryMin(query: any, minVal: number, normalized: boolean): any {
  // Two or-groups: PostgREST ANDs successive or() calls, so the row must be comparable AND clear the floor.
  const comparable = query.or(INFERRED_PERIOD_EXCLUSION);
  if (!normalized) return comparable.or(`salary_min.is.null,salary_min.gte.${minVal}`);
  return comparable.or(`salary_min.is.null,${salaryMinOrExpression(minVal)}`);
}

/**
 * The same comparison the query makes, for one row: is this row's STATED salary below the floor?
 *
 * Only used to mark rows a reader explicitly asked to see past their own floor (`belowFloor=1`). A row with no salary
 * is unknown, not below - the query keeps those too - and a row whose period was only inferred is not comparable, so
 * it is never called below either.
 */
/**
 * Row 537 (29 Dec 2026): a floor cannot be applied to a row that carries no comparable salary.
 *
 * Such a row is deliberately kept - 82.5% of active jobs carry no salary_min, and excluding them turned 825 marketing
 * jobs in India into one card on the owner's own screen - but it is not a strict match for the floor either: the floor
 * never reached it. Measured live on build f6d195232171, `?salaryMin=100000000` answered 25 rows with 0 of 25 carrying
 * any salary field and `x-cm-relaxed: none`, so the page claimed a floor it had not applied to a single row.
 *
 * This is the fact the response now discloses. It changes nothing about which rows are served or their order: a row
 * with no salary is still served, and still ranked where it ranked. What changes is that the page says so.
 */
export function salaryFloorUnapplied(
  row: { salary_min?: number | string | null; salary_period_inferred?: boolean | null; currency?: string | null },
  minUsdYearly: number,
  rates: Record<string, number> = STATIC_FX_RATES,
): boolean {
  if (!(minUsdYearly > 0)) return false;
  // A salary whose period was only inferred is not comparable, and `salaryBelowFloor` already refuses to call it below
  // the floor for that reason. It cannot be called at-or-above it either, so the floor did not reach this row.
  if (row.salary_period_inferred === true) return true;
  const raw = Number(row.salary_min);
  if (!Number.isFinite(raw) || raw <= 0) return true;
  const rate = rates[(row.currency || "USD").toUpperCase().trim()];
  return !(typeof rate === "number" && rate > 0);
}

export function salaryBelowFloor(
  row: { salary_min?: number | string | null; currency?: string | null; salary_period?: string | null; salary_period_inferred?: boolean | null },
  minUsdYearly: number,
  rates: Record<string, number> = STATIC_FX_RATES,
): boolean {
  if (row.salary_period_inferred === true) return false;
  const raw = Number(row.salary_min);
  if (!Number.isFinite(raw) || raw <= 0 || !(minUsdYearly > 0)) return false;
  const rate = rates[(row.currency || "USD").toUpperCase().trim()] ?? 1;
  if (!(rate > 0)) return false;
  const period = (row.salary_period || "yearly").toLowerCase() as keyof typeof ANNUALIZATION_FACTORS;
  const factor = ANNUALIZATION_FACTORS[period]?.factor ?? 1;
  return (raw / rate) * factor < minUsdYearly;
}
