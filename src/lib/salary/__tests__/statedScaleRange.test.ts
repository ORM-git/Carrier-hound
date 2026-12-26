/**
 * Row 218: a salary range that states its scale once did not parse at all. "INR 2.5-4L" came back as nothing - no min,
 * no max, not even the currency - so the row's salary_min was missing and every salary filter treated it as unknown,
 * while "INR 2,40,000.00 - 6,00,000.00" parsed fine. The scale belongs to the whole range, so it is written onto both
 * ends before anything parses them.
 */
import { describe, expect, it } from "vitest";
import { parseSalary } from "@/lib/salary/parser";

describe("a salary range that states its scale once", () => {
  it("parses the lakh shorthand on the lower end", () => {
    // The row's own example. The reader sees 2.5-4L; the column must not be empty.
    const parsed = parseSalary("INR 2.5-4L");
    expect(parsed.currency).toBe("INR");
    expect(parsed.salary_min).toBe(250_000);
    expect(parsed.salary_max).toBe(400_000);
  });

  it("parses a decimal lower end with no scale of its own", () => {
    expect(parseSalary("INR 2.4-6.5L")).toMatchObject({ salary_min: 240_000, salary_max: 650_000, currency: "INR" });
  });

  it("parses the word form as well as the letter", () => {
    expect(parseSalary("Rs 3-5 lakh")).toMatchObject({ salary_min: 300_000, salary_max: 500_000, currency: "INR" });
  });

  it("parses the lakh-per-annum form the same way", () => {
    expect(parseSalary("INR 12-18 LPA")).toMatchObject({ salary_min: 1_200_000, salary_max: 1_800_000, currency: "INR" });
  });

  it("leaves a range that states its scale on both ends alone", () => {
    // The form that already worked, and the one the row used to prove the parser was not simply broken.
    expect(parseSalary("INR 2.5L - 4L")).toMatchObject({ salary_min: 250_000, salary_max: 400_000 });
    expect(parseSalary("INR 2,40,000.00 - 6,00,000.00")).toMatchObject({ salary_min: 240_000, salary_max: 600_000 });
  });

  it("does not touch a range with no scale at all", () => {
    expect(parseSalary("USD 120,000 - 160,000")).toMatchObject({ salary_min: 120_000, salary_max: 160_000, currency: "USD" });
  });
});
