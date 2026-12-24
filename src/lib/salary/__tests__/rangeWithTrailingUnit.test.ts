// Row 218 (24 Dec 2026): "INR 1.2-2 Cr" parsed to nothing. The cause was not the crore suffix - the number loop knows
// `cr` - it was the range FORM: a range states its unit once, at the end, so the leading figure arrived unitless, the
// pair read as 1.2 against 20000000, and the scale check threw the range away. The same hole swallowed "INR 2.5-4L",
// "INR 2.4-6.5L" and "INR 12-20 Lakh", which is why three live rows carried a parsable range and a null salary_min.
//
// One cell per format the cards can print, because the fix is a text normalisation and a format it does not cover is a
// format that silently returns nothing again.
import { describe, expect, it } from "vitest";
import { parseSalary } from "@/lib/salary/parser";

const parsed = (text: string) => parseSalary(text as any) as any;

describe("a range whose unit is stated once, at the end", () => {
  it("reads a crore range", () => {
    const r = parsed("INR 1.2-2 Cr");
    expect(r.salary_min).toBe(12000000);
    expect(r.salary_max).toBe(20000000);
    expect(r.currency).toBe("INR");
  });

  it("reads a crore range spelled out", () => {
    const r = parsed("INR 1.2-2 crore");
    expect(r.salary_min).toBe(12000000);
    expect(r.salary_max).toBe(20000000);
  });

  it("reads a lakh range written with a bare L", () => {
    const r = parsed("INR 2.5-4L");
    expect(r.salary_min).toBe(250000);
    expect(r.salary_max).toBe(400000);
  });

  it("reads a lakh range with a decimal on both ends", () => {
    const r = parsed("INR 2.4-6.5L");
    expect(r.salary_min).toBe(240000);
    expect(r.salary_max).toBe(650000);
  });

  it("reads a lakh range spelled out", () => {
    const r = parsed("INR 12-20 Lakh");
    expect(r.salary_min).toBe(1200000);
    expect(r.salary_max).toBe(2000000);
  });

  it("still reads the formats that already worked", () => {
    const lakhpa = parsed("INR 12-15 LPA");
    expect(lakhpa.salary_min).toBe(1200000);
    expect(lakhpa.salary_max).toBe(1500000);
    const grouped = parsed("INR 2,40,000.00 - 6,00,000.00");
    expect(grouped.salary_min).toBe(240000);
    expect(grouped.salary_max).toBe(600000);
  });

  it("does not double a unit that both ends already carry", () => {
    const r = parsed("INR 2.5 L - 4 L");
    expect(r.salary_min).toBe(250000);
    expect(r.salary_max).toBe(400000);
  });

  it("leaves a single figure with its unit alone", () => {
    const r = parsed("INR 1.5 Cr");
    expect(r.salary_min).toBe(15000000);
  });
});
