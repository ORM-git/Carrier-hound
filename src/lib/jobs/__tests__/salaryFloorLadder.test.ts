import { describe, expect, it } from "vitest";
import { salaryFloorLabel, salaryFloorLadder } from "../filterValueLabels";

/**
 * Owner-reported, 18 Dec 2026: on an INR profile the Min Salary control was a USD slider - 0 to 250,000 in steps of
 * 10,000, labelled "$250k+" - so a rupee figure wore a dollar sign and was sent as dollars. The ladder and the label
 * are what stop the display and the filter from disagreeing about what the reader chose.
 */
describe("the salary floor's own range", () => {
  it("gives an INR reader a rupee ladder, not a dollar one", () => {
    const ladder = salaryFloorLadder("INR");
    expect(ladder.max).toBe(50_00_000);
    expect(ladder.step).toBe(1_00_000);
    expect(ladder.topLabel).toBe("₹50L+");
  });

  it("leaves the dollar ladder as it was", () => {
    const ladder = salaryFloorLadder("USD");
    expect(ladder.max).toBe(250_000);
    expect(ladder.step).toBe(10_000);
    expect(ladder.topLabel).toBe("$250k+");
  });

  it("falls back to dollars only when nothing names a currency", () => {
    expect(salaryFloorLadder(null).topLabel).toBe("$250k+");
  });
});

describe("the salary floor's label", () => {
  it("reads a rupee figure in lakhs", () => {
    expect(salaryFloorLabel("250000", "INR")).toBe("₹2.5L+/year");
    expect(salaryFloorLabel("2500000", "INR")).toBe("₹25L+/year");
    expect(salaryFloorLabel("50000", "INR")).toBe("₹50k+/year");
  });

  it("reads a dollar figure in thousands, as before", () => {
    expect(salaryFloorLabel("250000", "USD")).toBe("$250k+/year");
    expect(salaryFloorLabel("250000", null)).toBe("$250k+/year");
  });

  it("uses the currency's own symbol rather than a hardcoded dollar", () => {
    expect(salaryFloorLabel("250000", "EUR")).toContain("€");
  });

  it("says nothing for no floor", () => {
    expect(salaryFloorLabel("", "INR")).toBe("");
  });
});
