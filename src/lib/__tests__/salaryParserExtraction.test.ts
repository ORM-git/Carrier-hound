import { describe, it, expect } from "vitest";
import { parseSalary, stripRetirementMentions } from "@/lib/salary/parser";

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
