// Owner report, 12 Dec: Other held exactly one job because it was written as `category = 'other'` instead of being the
// remainder. A null category, an empty one, or a value no surface represents belongs in Other.
import { describe, expect, it } from "vitest";
import { otherCategoryClause, REPRESENTED_CATEGORY_VALUES } from "../otherCategory";

describe("Other is the remainder, not a column value", () => {
  it("matches null and anything outside the represented set", () => {
    const clause = otherCategoryClause(["data", "engineering", "other"])!;
    expect(clause).toContain("category.is.null");
    expect(clause).toContain("category.not.in.(data,engineering)");
    expect(clause).not.toContain("other,");
  });

  it("defaults to every value a surface can represent, so no request needs a second query", () => {
    expect(REPRESENTED_CATEGORY_VALUES).toContain("engineering");
    expect(REPRESENTED_CATEGORY_VALUES).toContain("data"); // an alias of data-analytics
    const clause = otherCategoryClause(null)!;
    expect(clause).toContain("category.is.null");
    expect(clause).toContain("engineering");
  });

  it("an unrepresented value is not in the set, so it lands in Other", () => {
    expect(REPRESENTED_CATEGORY_VALUES).not.toContain("enginering");
    expect(REPRESENTED_CATEGORY_VALUES).not.toContain("quantum-farming");
  });

  it("an empty list falls back to the represented values rather than matching the whole corpus", () => {
    expect(otherCategoryClause([])).toContain("category.is.null");
  });

  it("never emits an unsafe token", () => {
    const clause = otherCategoryClause(["data", "bad value);drop", "ok-1"])!;
    expect(clause).toBe("category.is.null,category.not.in.(data,ok-1)");
  });
});
