/**
 * The salary minimum carries the currency it was entered in. Before this, only the number reached the query, so an
 * INR target was compared as if it were USD: the rupee rows that dominate the feed passed almost any USD threshold.
 * These tests pin the two halves: the conversion, and that the same numeric target in two currencies selects two
 * different sets of rows.
 */
import { describe, expect, it } from "vitest";
import { applySalaryMin, salaryMinOrExpression, salaryMinToUsdYearly } from "../minFilter";

interface Row {
  currency: string | null;
  salary_period: string | null;
  salary_min: number;
}

/** Evaluates the PostgREST `or` expression this filter emits against a row, the way Postgres would read it. */
function matchesOrExpression(expression: string, row: Row): boolean {
  return expression.split(/,(?=and\()/).some((branch) => {
    const inner = branch.replace(/^and\(/, "").replace(/\)$/, "");
    return inner.split(",").every((cond) => {
      const [field, op, value] = cond.split(".");
      if (field === "salary_min" && op === "gte") return row.salary_min >= Number(value);
      if (field === "currency" && op === "eq") return row.currency === value;
      if (field === "currency" && op === "is" && value === "null") return row.currency === null;
      if (field === "salary_period" && op === "eq") return row.salary_period === value;
      if (field === "salary_period" && op === "is" && value === "null") return row.salary_period === null;
      throw new Error(`unhandled condition ${cond}`);
    });
  });
}

const rows: Row[] = [
  { currency: "USD", salary_period: "yearly", salary_min: 90000 }, // well above a 2,000,000 INR target
  { currency: "USD", salary_period: "yearly", salary_min: 20000 }, // below it in real terms
  { currency: "INR", salary_period: "yearly", salary_min: 3323700 }, // the SambaNova row from the report
  { currency: "INR", salary_period: "yearly", salary_min: 1200000 }, // below a 20L INR target
  { currency: "EUR", salary_period: "yearly", salary_min: 60000 },
];

const selected = (amount: number, currency: string) =>
  rows.filter((row) => matchesOrExpression(salaryMinOrExpression(salaryMinToUsdYearly(amount, currency)), row));

describe("salaryMinToUsdYearly", () => {
  it("converts the target into the unit the filter compares in", () => {
    expect(salaryMinToUsdYearly(2_000_000, "INR")).toBeCloseTo(23809.52, 1);
    expect(salaryMinToUsdYearly(2_000_000, "usd")).toBe(2_000_000);
  });

  it("treats a missing or unknown currency as USD, which is what the filter did before", () => {
    expect(salaryMinToUsdYearly(2_000_000, null)).toBe(2_000_000);
    expect(salaryMinToUsdYearly(2_000_000, undefined)).toBe(2_000_000);
    expect(salaryMinToUsdYearly(2_000_000, "SGD")).toBe(2_000_000);
  });
});

describe("currencies the feed carries have a rate of their own", () => {
  // Added 27 Dec 2026 with the four Gulf/Malaysian rates. The Keka adapter now stores the currency the board states
  // (AED, SAR, KWD, MYR appear on live boards), and a currency with no rate matches nothing, so without these the
  // rows would have left floor-filtered results as a side effect of storing truer data.
  const floor = () => salaryMinToUsdYearly(2_000_000, "INR"); // ~23,810 USD a year

  it("an AED row above an INR floor matches and one below it does not", () => {
    const above = { currency: "AED", salary_period: "monthly", salary_min: 12000 }; // ~144k AED/yr, ~39k USD
    const below = { currency: "AED", salary_period: "monthly", salary_min: 5000 }; // ~60k AED/yr, ~16k USD
    expect(matchesOrExpression(salaryMinOrExpression(floor()), above)).toBe(true);
    expect(matchesOrExpression(salaryMinOrExpression(floor()), below)).toBe(false);
  });

  it("a currency with no rate still matches nothing, which is the behaviour that did not change", () => {
    const unmatched = { currency: "XXX", salary_period: "yearly", salary_min: 99_000_000 };
    expect(matchesOrExpression(salaryMinOrExpression(floor()), unmatched)).toBe(false);
  });
});

describe("the same numeric target in two currencies selects different rows", () => {
  it("2,000,000 read as INR keeps the rows a rupee target should keep", () => {
    expect(selected(2_000_000, "INR")).toEqual([rows[0], rows[2], rows[4]]);
  });

  it("2,000,000 read as USD keeps nothing, because nothing is paid that much", () => {
    expect(selected(2_000_000, "USD")).toEqual([]);
  });

  it("the two currencies therefore disagree on the same number, which is the bug this fixes", () => {
    expect(selected(2_000_000, "INR")).not.toEqual(selected(2_000_000, "USD"));
  });

  it("a rupee target still excludes a rupee row below it", () => {
    expect(selected(2_000_000, "INR")).not.toContainEqual(rows[3]);
  });
});

describe("applySalaryMin keeps its two modes", () => {
  // Main, 29 Dec 2026: the converted threshold belongs to the mode that compares. With normalisation OFF the floor
  // narrows nothing, so emitting a converted number there is the bug this cell used to pin.
  it("passes the converted threshold through in the mode that compares", () => {
    const calls: any[] = [];
    const query: any = {
      not: () => query,
      gte: (field: string, value: number) => {
        calls.push(["gte", field, value]);
        return query;
      },
      or: (expression: string) => {
        calls.push(["or", expression]);
        return query;
      },
    };
    applySalaryMin(query, salaryMinToUsdYearly(2_000_000, "INR"), false);
    // OFF: the comparability group only. No converted floor is emitted at all.
    expect(calls).toHaveLength(1);
    expect(calls[0][0]).toBe("or");
    expect(String(calls[0][1])).toContain("salary_period_inferred");
    expect(String(calls[0][1])).not.toContain("salary_min.gte.");
    applySalaryMin(query, salaryMinToUsdYearly(2_000_000, "INR"), true);
    // ON: comparability group, then the floor with unknown salaries kept and the converted INR threshold.
    const raw = String(calls[2][1]);
    expect(raw).toContain("salary_min.is.null"); // unknown salaries are kept, not excluded
    expect(Number(raw.match(/salary_min\.gte\.([\d.]+)/)![1])).toBeCloseTo(23809.52, 1);
  });
});
