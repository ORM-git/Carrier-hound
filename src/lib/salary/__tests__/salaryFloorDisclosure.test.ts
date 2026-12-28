// Row 537 (29 Dec 2026): a salary floor that cannot reach a row must not be claimed by the page.
//
// Measured live on build f6d195232171: `?salaryMin=100000000` answered 200 with 25 rows, 0 of 25 carrying any salary
// field, and `x-cm-relaxed: none` - so the response claimed a floor it had applied to nothing. The rows are served on
// purpose (82.5% of active jobs carry no salary_min, and excluding them turned 825 marketing jobs in India into one
// card), so the fix is the disclosure, not the exclusion.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { salaryFloorUnapplied } from "../minFilter";

const FLOOR = 100_000; // USD per year

describe("row 537: the floor says when it could not reach a row", () => {
  it("a row with no salary at all: the floor was not applied to it", () => {
    expect(salaryFloorUnapplied({ salary_min: null }, FLOOR)).toBe(true);
    expect(salaryFloorUnapplied({ salary_min: 0 }, FLOOR)).toBe(true);
    expect(salaryFloorUnapplied({}, FLOOR)).toBe(true);
  });

  it("a row whose period was only inferred is not comparable, so the floor did not reach it either", () => {
    expect(salaryFloorUnapplied({ salary_min: 9_000_000, salary_period_inferred: true }, FLOOR)).toBe(true);
  });

  it("a currency with no rate cannot be compared", () => {
    expect(salaryFloorUnapplied({ salary_min: 9_000_000, currency: "ZZZ" }, FLOOR)).toBe(true);
  });

  it("a comparable row is left alone, above or below the floor", () => {
    // Above: the floor was applied and the row cleared it. Below: the floor was applied and the row is marked below it
    // by the ladder's own relaxation. Neither is a row the floor never reached.
    expect(salaryFloorUnapplied({ salary_min: 200_000, currency: "USD" }, FLOOR)).toBe(false);
    expect(salaryFloorUnapplied({ salary_min: 50_000, currency: "USD" }, FLOOR)).toBe(false);
  });

  it("no floor, no claim: nothing is unapplied when nothing was asked", () => {
    expect(salaryFloorUnapplied({ salary_min: null }, 0)).toBe(false);
  });

  it("the route actually reports it, rather than deciding something else inline", () => {
    // Same shape as probeChoice.test.ts: the decision has one home and the route is the caller. Without this the
    // predicate could be tested while the route quietly stopped using it - which is exactly how the page came to claim
    // a floor it had not applied.
    const route = readFileSync(join(process.cwd(), "src/app/api/jobs/recommended/route.ts"), "utf8");
    expect(route).toContain("salaryFloorUnapplied(j, salaryMinToUsdYearly(parseInt(salaryMinParam, 10), floorCurrencyOf()))");
    expect(route).toContain('"x-cm-salary-floor": "unapplied"');
    // And it is stated as a count of served rows, not as a claim about the request: the header is only written when a
    // row on the page actually escaped the floor.
    expect(route).toContain('...(salaryFloorUnappliedRows > 0 ? { "x-cm-salary-floor": "unapplied"');
  });
});
