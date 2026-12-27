import { describe, expect, it } from "vitest";
import { formatSalary } from "../parser";

describe("formatSalary period labels", () => {
  it.each([
    ["hourly", " /hr"],
    ["monthly", " /mo"],
    ["yearly", " /yr"],
    ["daily", " /day"],
    ["weekly", " /wk"],
  ])("labels %s as stated", (period, suffix) => {
    const out = formatSalary(100, 200, "USD", period);
    expect(out).not.toBeNull();
    expect(out!.endsWith(suffix)).toBe(true);
  });

  it("does not label a daily or weekly salary as per year", () => {
    expect(formatSalary(300, 400, "USD", "daily")).not.toContain("/yr");
    expect(formatSalary(1500, 2000, "USD", "weekly")).not.toContain("/yr");
  });

  it("omitSuffix drops the label and missing amounts stay null", () => {
    expect(formatSalary(100, 200, "USD", "daily", { omitSuffix: true })).not.toContain("/day");
    expect(formatSalary(null, null, "USD", "daily")).toBeNull();
  });
});
