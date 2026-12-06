import { describe, expect, it } from "vitest";
import { orderSalaryRange as o } from "../salaryRangeOrder";

describe("orderSalaryRange", () => {
  it("swaps an inverted range", () => {
    expect(o({ min: 150000, max: 90000 })).toEqual({ min: 90000, max: 150000, swapped: true });
  });
  it("leaves ordered, equal and one-sided ranges alone", () => {
    expect(o({ min: 90000, max: 150000 }).swapped).toBe(false);
    expect(o({ min: 5, max: 5 })).toEqual({ min: 5, max: 5, swapped: false });
    expect(o({ min: 70000, max: null })).toEqual({ min: 70000, max: null, swapped: false });
    expect(o({ min: undefined, max: 70000 })).toEqual({ min: null, max: 70000, swapped: false });
  });
  it("nulls non-finite or negative values instead of guessing", () => {
    expect(o({ min: NaN, max: 10 })).toEqual({ min: null, max: 10, swapped: false });
    expect(o({ min: -5, max: 10 })).toEqual({ min: null, max: 10, swapped: false });
    expect(o({ min: Infinity, max: 10 }).min).toBeNull();
  });
  it("every row written by a mixed batch satisfies min <= max", () => {
    const rows = [[1, 2], [9, 3], [null, 4], [7, null], [8, 8]].map(([a, b]) => o({ min: a as number | null, max: b as number | null }));
    for (const r of rows) if (r.min !== null && r.max !== null) expect(r.min <= r.max).toBe(true);
  });
});
