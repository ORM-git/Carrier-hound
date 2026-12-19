// The committed list the sample generator reads must be the picker's own list. Without this, adding a category to the
// taxonomy leaves the demo silently unable to show it - which is the defect the owner reported at 12:01 in another
// surface's clothes: he picked Sales and the feed answered with Engineering.
import { describe, expect, it } from "vitest";
import { JOB_FUNCTION_VALUES } from "@/lib/jobs/jobFunctions";
import { PICKER_CATEGORIES } from "@/lib/demo/pickerCategories";

describe("the committed picker list is the picker's list", () => {
  it("equals JOB_FUNCTION_VALUES", () => {
    expect([...PICKER_CATEGORIES].sort()).toEqual([...JOB_FUNCTION_VALUES].sort());
  });

  it("carries no duplicates and no blanks", () => {
    expect(new Set(PICKER_CATEGORIES).size).toBe(PICKER_CATEGORIES.length);
    expect(PICKER_CATEGORIES.every((value) => typeof value === "string" && value.trim() === value && value)).toBe(true);
  });
});

// The hole the list test could not see (main, 19 Dec 2026, from the keeper): the committed list can equal
// JOB_FUNCTION_VALUES while the committed SAMPLE carries none of a category's rows, so a green suite would have merged
// a demo that opens empty for eleven of seventeen picker categories. These assert the sample itself, category by
// category, which is the only shape that catches a stale or partial regeneration.
import generatedSample from "@/lib/demo/demoSample.generated.json";

describe("the committed sample covers every picker category", () => {
  const rows = (generatedSample as { rows: Array<{ category?: string }> }).rows ?? [];

  it("has rows at all", () => {
    expect(rows.length).toBeGreaterThan(0);
  });

  it("carries at least one row for every category the picker can submit", () => {
    const covered = new Set(rows.map((row) => String(row.category ?? "").trim()));
    const missing = PICKER_CATEGORIES.filter((category) => !covered.has(category));
    // Named, so a failure says which categories are uncovered rather than only that something is.
    expect(missing).toEqual([]);
  });

  it("carries no row from outside the picker's list", () => {
    const outside = [...new Set(rows.map((row) => String(row.category ?? "").trim()))].filter(
      (category) => category && !PICKER_CATEGORIES.includes(category),
    );
    expect(outside).toEqual([]);
  });
});
