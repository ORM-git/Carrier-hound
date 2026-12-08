import { describe, it, expect } from "vitest";
import { applyCategoryFallback, categoryFallbackOrClause, CATEGORY_TITLE_FALLBACK_TERMS } from "@/lib/jobs/categoryTitleFallback";

const rec = () => {
  const calls: Array<[string, ...unknown[]]> = [];
  const q: any = { or: (c: string) => (calls.push(["or", c]), q), eq: (c: string, v: unknown) => (calls.push(["eq", c, v]), q) };
  return { q, calls };
};

// Mirrors PostgREST imatch with \y word boundaries (POSIX regex, case-insensitive).
const wholeWord = (title: string, term: string) => new RegExp(`\\b${term}\\b`, "i").test(title);

describe("category title fallback", () => {
  it("is whole-word: no substring match like Preconstruction", () => {
    expect(wholeWord("Preconstruction Manager", "construction")).toBe(false);
    expect(wholeWord("Construction Foreman", "construction")).toBe(true);
    expect(wholeWord("Hotel Front Desk", "hotel")).toBe(true);
    expect(wholeWord("Hoteliers Association Lead", "hotel")).toBe(false);
  });
  it("clause keeps category.eq first and uses imatch with \\y boundaries, no ilike", () => {
    const c = categoryFallbackOrClause("construction-trades")!;
    expect(c.startsWith("category.eq.construction-trades,")).toBe(true);
    expect(c).toContain("title.imatch.\\yconstruction\\y");
    expect(c).toContain("title.imatch.\\yelectrician\\y");
    expect(c).not.toContain("ilike");
    expect(categoryFallbackOrClause("logistics")).toContain("title.imatch.\\ysupply chain\\y");
  });
  it("covers the five categories, nothing else", () => {
    expect(Object.keys(CATEGORY_TITLE_FALLBACK_TERMS).sort()).toEqual(["construction-trades", "education", "hospitality", "logistics", "retail"]);
    expect(categoryFallbackOrClause("engineering")).toBeNull();
  });
  it("fallback on: one or() with the clause", () => {
    const { q, calls } = rec();
    applyCategoryFallback(q, "retail", true);
    expect(calls).toEqual([["or", categoryFallbackOrClause("retail", true)]]);
  });
  it("fallback off (after the backfill): category eq only, no title match", () => {
    const { q, calls } = rec();
    applyCategoryFallback(q, "hospitality", false);
    expect(calls).toEqual([["eq", "category", "hospitality"]]);
  });
});
