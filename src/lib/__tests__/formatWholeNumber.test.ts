import { describe, expect, it } from "vitest";
import { formatWholeNumber } from "../formatWholeNumber";

describe("formatWholeNumber", () => {
  it("preserves integers and rounds fractional values half up", () => {
    expect(formatWholeNumber(90)).toBe("90");
    expect(formatWholeNumber(90.21)).toBe("90");
    expect(formatWholeNumber(87.6)).toBe("88");
    expect(formatWholeNumber(90.5)).toBe("91");
  });

  it("keeps positive scores from displaying as zero after rounding", () => {
    expect(formatWholeNumber(0.4)).toBe("1");
    expect(formatWholeNumber(0)).toBe("0");
  });

  it("prints 100 for an exact maximum and for a half-up rounded value", () => {
    expect(formatWholeNumber(100)).toBe("100");
    expect(formatWholeNumber(99.5)).toBe("100");
  });

  it("returns an empty display string for missing or non-finite values", () => {
    expect(formatWholeNumber(null)).toBe("");
    expect(formatWholeNumber(undefined)).toBe("");
    expect(formatWholeNumber(Number.NaN)).toBe("");
    expect(formatWholeNumber(Number.POSITIVE_INFINITY)).toBe("");
    expect(formatWholeNumber(Number.NEGATIVE_INFINITY)).toBe("");
  });
});
