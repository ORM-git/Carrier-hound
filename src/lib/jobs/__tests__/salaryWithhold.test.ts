/**
 * The rule that decides whether a row's salary reaches a reader, in one place. src/app/api/jobs/search/route.ts used
 * to carry it four times: three adjacent fields in the single-job branch (salary, salary_display, salary_original) and
 * a second copy in the list's guest/Free preview builder. Only one of those copies had a cell that could notice it
 * changing, so the other two could drift with the suite green. These cells pin the rule itself; the route cells pin
 * that each branch actually reads it.
 */
import { describe, expect, it } from "vitest";
import { withholdsSalary } from "@/lib/jobs/salaryWithhold";

describe("withholdsSalary", () => {
  it("a guest is withheld the pay", () => {
    expect(withholdsSalary({ isPro: false, userId: null })).toBe(true);
    expect(withholdsSalary({ isPro: false, userId: undefined })).toBe(true);
  });

  it("a signed-in Free reader keeps the pay: the guest is the tier that loses it, not the unpaid account", () => {
    expect(withholdsSalary({ isPro: false, userId: "u-free" })).toBe(false);
  });

  it("Pro keeps the pay", () => {
    expect(withholdsSalary({ isPro: true, userId: "u-pro" })).toBe(false);
    expect(withholdsSalary({ isPro: true, userId: null })).toBe(false);
  });

  it("an inactive row withholds the pay from every tier", () => {
    expect(withholdsSalary({ isInactive: true, isPro: true, userId: "u-pro" })).toBe(true);
    expect(withholdsSalary({ isInactive: true, isPro: false, userId: "u-free" })).toBe(true);
    expect(withholdsSalary({ isInactive: true, isPro: false, userId: null })).toBe(true);
  });
});
