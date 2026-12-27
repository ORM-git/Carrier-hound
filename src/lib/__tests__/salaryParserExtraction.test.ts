import { describe, it, expect } from "vitest";
import { parseSalary, stripRetirementMentions, detectPayPeriod, detectStatedPayPeriod } from "@/lib/salary/parser";

// Regression cover for three extraction defects found on a 500-row production sample (2026-12-10):
// a 401K-band salary was eaten by the retirement stripper, Amazon's pay line puts the currency code
// after the amounts, and the snippet labels were English-only.
describe("salary extraction: 401(k) must not eat a 401K salary", () => {
  it("keeps both ends of a 401K band", () => {
    const r = parseSalary("$401K – $445K • Offers Equity", { isExplicitSalaryField: true });
    expect([r.salary_min, r.salary_max, r.currency, r.salary_period]).toEqual([401000, 445000, "USD", "yearly"]);
  });

  it("keeps a 401K as the upper bound", () => {
    const r = parseSalary("$300K - $401K", { isExplicitSalaryField: true });
    expect([r.salary_min, r.salary_max]).toEqual([300000, 401000]);
  });

  it("still strips a real retirement mention", () => {
    expect(parseSalary("We offer a 401(k) match and health cover.").salary_text).toBeNull();
    expect(parseSalary("401k, dental, vision. Pay range: $120,000 - $140,000.").salary_min).toBe(120000);
  });

  it("leaves a salary untouched next to a retirement mention", () => {
    const r = parseSalary("Benefits include a 401k plan with 4% match. The salary range is $150,000 - $180,000 per year.");
    expect([r.salary_min, r.salary_max]).toEqual([150000, 180000]);
  });

  it("protects salary-shaped 401K tokens and replaces the rest", () => {
    expect(stripRetirementMentions("$401K and 401k plan")).toBe("$401K and retirement_plan plan");
  });
});

describe("salary extraction: currency code after the amounts", () => {
  it("reads Amazon's pay line", () => {
    const r = parseSalary("USA, WA, Seattle - 168,100.00 - 227,400.00 USD annually");
    expect([r.salary_min, r.salary_max, r.currency, r.salary_period]).toEqual([168100, 227400, "USD", "yearly"]);
  });

  it("reads an hourly Amazon line", () => {
    const r = parseSalary("USA, VA, Suffolk - 35.00 - 35.00 USD hourly");
    expect([r.salary_min, r.salary_max, r.currency, r.salary_period]).toEqual([35, 35, "USD", "hourly"]);
  });
});

describe("salary extraction: non-English labels", () => {
  it("reads a German salary band with dotted thousands", () => {
    const r = parseSalary("Das Gehaltsband für diese Position liegt zwischen 32.000 EUR und 32.400 EUR brutto jährlich.");
    expect([r.salary_min, r.salary_max, r.currency, r.salary_period]).toEqual([32000, 32400, "EUR", "yearly"]);
  });

  it("reads a Spanish salary sentence", () => {
    const r = parseSalary("El salario es de 45.000 EUR a 55.000 EUR brutos al año.");
    expect([r.salary_min, r.salary_max, r.currency]).toEqual([45000, 55000, "EUR"]);
  });
});

// The pay period is what annualises the figure, so a wrong period is a silent factor-of-12 or -52 error.
// parseSalary now prefers the strict, stated detector and falls back to the loose one only when the snippet
// states no period at all. Strict wins on purpose: the loose detector fires on bare words that are not a
// period statement ("PM" as per month, "hr", "yr") and answers by its own priority order, so on
// "Product Manager (PM) ... per year" it used to say monthly and annualise the figure by 12.
describe("salary extraction: the stated pay period wins over a bare period word", () => {
  it("does not read PM as per month", () => {
    const text = "Product Manager (PM). Salary range: $150,000 - $170,000 per year.";
    expect(detectPayPeriod(text)).toBe("monthly"); // the loose detector on its own
    expect(detectStatedPayPeriod(text)).toBe("yearly");
    const r = parseSalary(text, { isExplicitSalaryField: true });
    expect([r.salary_min, r.salary_max, r.salary_period]).toEqual([150000, 170000, "yearly"]);
  });

  it("does not read a bare hr as hourly when the text states a year", () => {
    const text = "Rate: $55 hr, about $114,000 annually.";
    expect(detectPayPeriod(text)).toBe("hourly");
    expect(detectStatedPayPeriod(text)).toBe("yearly");
  });

  it("falls back to the loose detector when no period is stated", () => {
    const monthly = parseSalary("$5,000 mo", { isExplicitSalaryField: true });
    expect([monthly.salary_min, monthly.salary_period]).toEqual([5000, "monthly"]);
    const hourly = parseSalary("Rate: $55 hr", { isExplicitSalaryField: true });
    expect([hourly.salary_min, hourly.salary_period]).toEqual([55, "hourly"]);
  });

  it("leaves the period unknown when the text states two, then keeps the loose answer", () => {
    const text = "$4,000 per month, $48,000 per year";
    expect(detectStatedPayPeriod(text)).toBeNull();
    expect(detectPayPeriod(text)).toBe("monthly"); // unchanged from before this change
  });

  it("still refuses a bare daily or weekly rate", () => {
    expect(parseSalary("Salary: $500 per day", { isExplicitSalaryField: true }).salary_text).toBeNull();
    expect(parseSalary("Salary: $1,200 per week", { isExplicitSalaryField: true }).salary_text).toBeNull();
  });
});
