import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { categoryKey, orderByExactCategory, splitByExactCategory } from "@/lib/jobs/exactCategory";

/**
 * Owner, 13 Dec: "agar me design ka kar rha hnu first design ka hi ana chyiye ye kya engineering productivity agaya
 * he". He picked Design & UX and the list answered with engineering rows above the design ones, because the order was
 * the score and a marketing role scores well for him wherever it is filed.
 *
 * Owner, 14 Dec: roles are what the score is for, the category is what the list is asked to be.
 *
 * These are the rows from that live list, in the order it served them: a design row at 32% followed by an
 * off-category row at 58%.
 */
const LIVE_ROWS = [
  { id: "graphic-designer", category: "design", score: 32 },
  { id: "senior-sem", category: "other", score: 58 },
  { id: "qa-automation", category: "design", score: 40 },
  { id: "ppm-consultant", category: "engineering", score: 39 },
  { id: "ui-ux", category: "design", score: 40 },
  { id: "devops-lead", category: "devops", score: 39 },
];

describe("exact category first", () => {
  it("keeps every row of the picked category above every other row, whatever the scores", () => {
    const ordered = orderByExactCategory(LIVE_ROWS, "design");
    const lastExact = ordered.map((r) => r.category).lastIndexOf("design");
    const firstOther = ordered.findIndex((r) => r.category !== "design");
    expect(firstOther).toBeGreaterThan(lastExact);
    // The 58% off-category row is no longer above a 32% design row.
    expect(ordered.map((r) => r.id)).toEqual([
      "graphic-designer",
      "qa-automation",
      "ui-ux",
      "senior-sem",
      "ppm-consultant",
      "devops-lead",
    ]);
  });

  it("reports where the boundary goes, so the page can draw one", () => {
    const split = splitByExactCategory(LIVE_ROWS, "design");
    expect(split.exact).toHaveLength(3);
    expect(split.relaxed).toHaveLength(3);
    expect(split.firstRelaxedIndex).toBe(3);
  });

  it("preserves arrival order inside each group", () => {
    const split = splitByExactCategory(LIVE_ROWS, "design");
    expect(split.exact.map((r) => r.score)).toEqual([32, 40, 40]);
    expect(split.relaxed.map((r) => r.score)).toEqual([58, 39, 39]);
  });

  it("reports no boundary at all when every row is in the picked category", () => {
    // A list where nothing was relaxed must not draw a divider: there is nothing to divide.
    const allDesign = LIVE_ROWS.filter((r) => r.category === "design");
    const split = splitByExactCategory(allDesign, "design");
    expect(split.exact).toHaveLength(3);
    expect(split.relaxed).toHaveLength(0);
    expect(split.firstRelaxedIndex).toBe(-1);
    expect(orderByExactCategory(allDesign, "design")).toEqual(allDesign);
  });

  it("puts every exact row above the boundary on a long list, not just a few", () => {
    // The live list: 25 design rows and 24 others. The first off-category row has to land at 25, not at 4.
    const rows = [
      ...Array.from({ length: 25 }, (_, i) => ({ id: `d${i}`, category: "design", score: 30 + i })),
      ...Array.from({ length: 24 }, (_, i) => ({ id: `o${i}`, category: i % 2 ? "engineering" : "other", score: 60 - i })),
    ];
    const split = splitByExactCategory(rows, "design");
    expect(split.firstRelaxedIndex).toBe(25);
    const ordered = orderByExactCategory(rows, "design");
    expect(ordered.slice(0, 25).every((r) => r.category === "design")).toBe(true);
    expect(ordered.slice(25).every((r) => r.category !== "design")).toBe(true);
  });

  it("moves nothing when no category was picked", () => {
    for (const none of ["", null, undefined, "all"] as (string | null | undefined)[]) {
      const split = splitByExactCategory(LIVE_ROWS, none);
      expect(split.exact).toHaveLength(LIVE_ROWS.length);
      expect(split.relaxed).toHaveLength(0);
      expect(split.firstRelaxedIndex).toBe(-1);
      expect(orderByExactCategory(LIVE_ROWS, none)).toEqual(LIVE_ROWS);
    }
  });

  it("matches the category the way the route stores it", () => {
    expect(categoryKey("Design")).toBe("design");
    expect(categoryKey(" design ")).toBe("design");
    expect(orderByExactCategory([{ category: "Design" }, { category: "other" }], "design")).toHaveLength(2);
  });

  it("the jobs page draws the divider only where a boundary exists", () => {
    const page = fs.readFileSync(path.join(__dirname, "..", "..", "..", "app", "jobs", "page.tsx"), "utf8");
    // Gated on the index the split reports, which is -1 for an all-exact list and for a reader who picked no
    // category, so neither draws a divider.
    expect(page).toContain('data-testid="category-boundary"');
    expect(page).toContain("More jobs outside");
    expect(page).toContain("index === categorySplit.firstRelaxedIndex &&");
    expect(page).toContain("splitByExactCategory(listedJobs, effectiveCategories)");
  });

  it("a saved set of categories counts every one of them as exact", () => {
    // The preferences sheet saves a set, not one value. A reader who saved Retail and Design gets both above the
    // boundary, and the marketing row below it.
    const rows = [
      { id: "m", category: "marketing" },
      { id: "r", category: "retail" },
      { id: "d", category: "design" },
      { id: "e", category: "engineering" },
    ];
    const split = splitByExactCategory(rows, ["retail", "design"]);
    expect(split.exact.map((r) => r.id)).toEqual(["r", "d"]);
    expect(split.relaxed.map((r) => r.id)).toEqual(["m", "e"]);
    expect(split.firstRelaxedIndex).toBe(2);
    expect(orderByExactCategory(rows, ["Retail", "Design"]).map((r) => r.id)).toEqual(["r", "d", "m", "e"]);
  });

  it("the page takes the categories from the server, so a saved pick behaves like a filter pick", () => {
    // The sheet writes a saved preference and never the URL, so selectedCategory is empty for that reader. The page
    // has to order by what the server says it applied, or that reader gets neither the ordering nor the divider.
    const page = fs.readFileSync(path.join(__dirname, "..", "..", "..", "app", "jobs", "page.tsx"), "utf8");
    expect(page).toContain("appliedCategories");
    expect(page).toContain("splitByExactCategory(listedJobs, effectiveCategories)");
    expect(page).toContain("orderByExactCategory(result, effectiveCategories)");
  });
});
