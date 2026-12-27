import { describe, expect, it } from "vitest";
import { resolveCategoryParam } from "@/lib/jobs/categoryParam";
import { categoryFallbackOrClause } from "@/lib/jobs/categoryTitleFallback";

/**
 * A canonical chip expands into member slugs before the query is built. Any member without a term list fell to the
 * raw `category.ilike.%slug%,title.ilike.%slug%` else, which is the predicate shape that makes hr and logistics cost
 * about fifty times an engineering query: the planner walks the newest-first index and discards almost everything it
 * reads before it has a page.
 *
 * This pins the shape, not the wording: for these chips every expanded member must compile to a clause.
 */
const chips = ["hr", "logistics", "marketing", "mobile-dev", "data-analytics", "cyber-security"];

describe("no expanded member falls back to the raw substring else", () => {
  it.each(chips)("%s expands only into values with a clause", (chip) => {
    const resolved = resolveCategoryParam(chip);
    expect(resolved.kind).toBe("resolved");
    // The canonical key itself is exempt: the route gives those an explicit branch before the fallback runs.
    const members = (resolved as { values: string[] }).values.slice(1);
    expect(members.filter((v) => !categoryFallbackOrClause(v, true))).toEqual([]);
  });

  it("keeps the canonical key first, so the exact category value is still matched", () => {
    for (const chip of chips) {
      expect((resolveCategoryParam(chip) as { values: string[] }).values[0]).toBe(chip);
    }
  });

  it("compiles hr to category equality OR whole-phrase title matches, never a substring", () => {
    const clause = categoryFallbackOrClause("hr", true)!;
    expect(clause.startsWith("category.eq.hr,")).toBe(true);
    expect(clause).toContain("title.imatch.\\yhuman resources\\y");
    expect(clause).not.toContain("ilike");
  });
});
