import { describe, it, expect } from "vitest";
import { parseSalary } from "@/lib/salary/parser";

// Indian lakh grouping ("4,00,000" = 400000, not 4,000,000) and single-amount salary fields.
// Checked against the 1,652-row salary_text backfill population (2026-12-10): 369 of the parsed rows are INR
// and every one of them carries lakh grouping, so a grouping slip would corrupt the whole INR block.
describe("salary parser: Indian lakh grouping", () => {
  it("reads a lakh-grouped range", () => {
    const r = parseSalary("INR 3,00,000.00 - 4,00,000.00", { isExplicitSalaryField: true });
    expect([r.salary_min, r.salary_max, r.currency, r.salary_period]).toEqual([300000, 400000, "INR", "yearly"]);
  });

  it("reads a crore-band lakh range", () => {
    const r = parseSalary("INR 70,00,000.00 - 75,00,000.00", { isExplicitSalaryField: true });
    expect([r.salary_min, r.salary_max]).toEqual([7000000, 7500000]);
  });

  it("reads a single lakh amount as one value, not a range", () => {
    const r = parseSalary("INR 4,00,000", { isExplicitSalaryField: true });
    expect([r.salary_min, r.salary_max, r.currency]).toEqual([400000, 400000, "INR"]);
  });

  it("reads fifty lakh as 5,000,000", () => {
    const r = parseSalary("INR 50,00,000", { isExplicitSalaryField: true });
    expect([r.salary_min, r.salary_max]).toEqual([5000000, 5000000]);
  });

  it("rejects the 4-lakh-to-50-lakh band on the ratio guard", () => {
    // 125x between the ends: not a pay band, and the guard is what keeps a garbled range out of the table.
    const r = parseSalary("INR 4,00,000.00 - 50,00,000.00", { isExplicitSalaryField: true });
    expect(r.salary_min).toBeNull();
  });

  it("still rejects a bare dollar amount outside an explicit salary field", () => {
    expect(parseSalary("$500,000").salary_min).toBeNull();
  });

  it("keeps western grouping intact", () => {
    const r = parseSalary("$120,000 - $150,000", { isExplicitSalaryField: true });
    expect([r.salary_min, r.salary_max]).toEqual([120000, 150000]);
  });
});

describe("salary parser: spellings of the same figures (31 Dec 2026)", () => {
  const read = (text: string) => {
    const r = parseSalary(text);
    return [r.salary_min, r.salary_max, r.currency, r.salary_period];
  };

  it("reads lacs as lakh, in a range, alone, and without a space", () => {
    expect(read("\u20b93 - 5 Lacs P.A.")).toEqual([300000, 500000, "INR", "yearly"]);
    expect(read("INR 4.5 lacs per annum")).toEqual([450000, 450000, "INR", "yearly"]);
    expect(read("\u20b93-5Lacs")).toEqual(read("\u20b93-5 Lakh"));
  });

  it("reads Swiss thousands with either apostrophe", () => {
    expect(read("CHF 90'000 - 110'000")).toEqual([90000, 110000, "CHF", "yearly"]);
    expect(read("CHF 90\u2019000 - 110\u2019000 per year")).toEqual([90000, 110000, "CHF", "yearly"]);
  });

  it("does not join an apostrophe that groups nothing", () => {
    expect(read("$20 - $25 per hour, summer '26 5'11")).toEqual(read("$20 - $25 per hour, summer 26 5 11"));
  });
});
