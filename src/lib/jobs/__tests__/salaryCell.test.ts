import { describe, expect, it } from "vitest";
import { salaryCellLabel } from "../salaryCell";

describe("salaryCellLabel", () => {
  it("prints the currency once and compacts both ends of a range", () => {
    expect(salaryCellLabel("\u20b92,40,000 - \u20b93,60,000 /yr")).toBe("\u20b92.4-3.6L");
    expect(salaryCellLabel("\u20b915,00,000 - \u20b925,00,000 /yr")).toBe("\u20b915-25L");
    expect(salaryCellLabel("\u00a355,000 - \u00a370,000 /yr")).toBe("\u00a355-70k");
    expect(salaryCellLabel("$120,000 - $160,000 /yr")).toBe("$120-160k");
    expect(salaryCellLabel("\u20ac60,000 - \u20ac80,000 /yr")).toBe("\u20ac60-80k");
  });

  it("keeps a period that is not yearly, because it changes what the number means", () => {
    expect(salaryCellLabel("\u20b950,000 - \u20b970,000 /mo")).toBe("\u20b950-70k/mo");
    expect(salaryCellLabel("$45 - $60 /hr")).toBe("$45-60/hr");
    expect(salaryCellLabel("\u20b950,000 /mo")).toBe("\u20b950k/mo");
  });

  it("handles a single value and an already-compact range", () => {
    expect(salaryCellLabel("\u20b92,40,000 /yr")).toBe("\u20b92.4L");
    expect(salaryCellLabel("\u20b940L - \u20b960L")).toBe("\u20b940-60L");
    expect(salaryCellLabel("\u20b93L - \u20b95L")).toBe("\u20b93-5L");
    expect(salaryCellLabel("\u00a360k - \u00a380k")).toBe("\u00a360-80k");
  });

  it("keeps the unit on both ends when the two ends land on different units", () => {
    expect(salaryCellLabel("\u20b990,000 - \u20b91,20,000 /yr")).toBe("\u20b990k-1.2L");
  });

  it("returns anything it cannot read untouched", () => {
    expect(salaryCellLabel("Unlisted")).toBe("Unlisted");
    expect(salaryCellLabel("Competitive")).toBe("Competitive");
    expect(salaryCellLabel("Rs40L - Rs60L")).toBe("Rs40L - Rs60L");
    expect(salaryCellLabel("\u20b940L - Rs60L")).toBe("\u20b940L - Rs60L");
    expect(salaryCellLabel("")).toBe("");
    expect(salaryCellLabel(null)).toBe("");
  });

  it("is never longer than the value it was given", () => {
    const cases = [
      "\u20b92,40,000 - \u20b93,60,000 /yr",
      "\u00a355,000 - \u00a370,000 /yr",
      "$120,000 - $160,000 /yr",
      "\u20b92,40,000 /yr",
    ];
    for (const c of cases) expect(salaryCellLabel(c).length).toBeLessThan(c.length);
  });
});
