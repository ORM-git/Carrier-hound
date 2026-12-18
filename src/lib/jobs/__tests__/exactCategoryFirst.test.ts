import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { categoryKey, isExactCategoryRow, orderByExactCategory, resolvedCategoryKey, resolvedCategoryKeys, splitByExactCategory } from "@/lib/jobs/exactCategory";
import { categoryPickLabel, jobFunctionLabel } from "@/lib/jobs/jobFunctions";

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
    expect(page).toContain("splitByExactCategory(listedJobs, selectedCategory)");
  });
});

/**
 * Owner, 14 Dec: the boundary is a claim about the list, so it has to be computed from the same category the route
 * filtered on. A URL can carry the chip's display slug, the display name itself, or a taxonomy alias, and the route
 * resolves every one of those before it queries. The page compared the raw string, so on those URLs the server ordered
 * the list correctly and the page then split it against a value no row carries: every row fell past the boundary and
 * the divider said the whole list was outside the category the reader picked.
 */
describe("the boundary is computed from the category the route filtered on", () => {
  const MARKETING_ROWS = [
    { id: "growth", category: "marketing", score: 61 },
    { id: "brand", category: "marketing", score: 44 },
    { id: "backend", category: "engineering", score: 52 },
    { id: "nurse", category: "healthcare", score: 31 },
  ];

  it("counts the rows as exact when the URL carries the chip's display slug", () => {
    // The chip labelled "Marketing & Growth" reaches the URL slugified, and the stored category is `marketing`.
    const split = splitByExactCategory(MARKETING_ROWS, "marketing-and-growth");
    expect(split.exact.map((r) => r.id)).toEqual(["growth", "brand"]);
    expect(split.firstRelaxedIndex).toBe(2);
    expect(orderByExactCategory(MARKETING_ROWS, "marketing-and-growth").map((r) => r.id)).toEqual([
      "growth",
      "brand",
      "backend",
      "nurse",
    ]);
  });

  it("counts them as exact for the display name and for a taxonomy alias too", () => {
    expect(splitByExactCategory(MARKETING_ROWS, "Marketing & Growth").firstRelaxedIndex).toBe(2);
    expect(splitByExactCategory(MARKETING_ROWS, "seo").firstRelaxedIndex).toBe(2);
  });

  it("keeps the value as given, so a slug that is also an alias of another keeps its own rows", () => {
    // "engineering" is a submitted chip value and an alias of the `software` slug, and rows are stored as
    // `engineering`. Resolving to the canonical alone would empty the engineering list and draw a divider above row 1.
    const rows = [
      { id: "e1", category: "engineering" },
      { id: "m1", category: "marketing" },
    ];
    expect(resolvedCategoryKeys("engineering")).toEqual(["engineering", "software"]);
    expect(splitByExactCategory(rows, "engineering").firstRelaxedIndex).toBe(1);
  });

  it("draws no boundary for a special key, which is a predicate and not a category", () => {
    // trending / tech / internships / remote / fresher have their own branch in the route and never filter a category.
    for (const special of ["trending", "tech", "internships", "remote", "fresher"]) {
      const split = splitByExactCategory(MARKETING_ROWS, special);
      expect(split.firstRelaxedIndex).toBe(-1);
      expect(split.exact).toHaveLength(MARKETING_ROWS.length);
    }
  });

  it("names the pick with one value for the boundary and the active-filter chip", () => {
    expect(resolvedCategoryKey("marketing-and-growth")).toBe("marketing");
    expect(resolvedCategoryKey("Marketing & Growth")).toBe("marketing");
    expect(resolvedCategoryKey("engineering")).toBe("software");
    expect(resolvedCategoryKey("")).toBe("");
  });

  it("falls back to the value as given when the taxonomy does not know it", () => {
    expect(resolvedCategoryKeys("quantum-computing-qa-probe")).toEqual(["quantum-computing-qa-probe"]);
    expect(resolvedCategoryKeys("")).toEqual([]);
    expect(resolvedCategoryKeys(null)).toEqual([]);
  });

  it("labels the boundary with the same category the split used", () => {
    // A URL carrying the chip's own display slug must label the boundary with the chip's words, not the slug: that is
    // what this case has always protected. It is now asserted on the resolver rather than on the page's source text,
    // because the label also has to survive a pick whose canonical slug the picker's map does not carry (row 95).
    for (const value of ["marketing-and-growth", "Marketing & Growth", "seo"]) {
      expect(categoryPickLabel(value)).toBe(jobFunctionLabel(resolvedCategoryKey(value)));
    }
    // And the page still names the category through one resolver, for the boundary and for the active-filter chip.
    const page = fs.readFileSync(path.join(__dirname, "..", "..", "..", "app", "jobs", "page.tsx"), "utf8");
    expect(page).toContain("categoryPickLabel(selectedCategory)");
    expect(page).not.toContain("jobFunctionLabel(resolvedCategoryKey(selectedCategory))");
  });
});

/**
 * Owner, 14 Dec: the boundary is a claim about the list, and for a bridged chip the fact is per row, not per request.
 * cyber-security and mobile-dev have no stored rows - ingestion never writes those slugs - so the route answers them
 * from title terms, and every row it serves is stored devops, engineering or other. A value set cannot say they
 * belong; the route stamps each row with the answer its own predicate gave.
 */
describe("the route's per-row category stamp decides the boundary", () => {
  const BRIDGED = [
    { id: "sec-eng", category: "devops", title: "Security Engineer", categoryMatch: true },
    { id: "soc", category: "other", title: "SOC Analyst", categoryMatch: true },
    { id: "relaxed", category: "marketing", title: "Growth Marketer", categoryMatch: false },
  ];

  it("puts a row the category predicate admitted above the line whatever its stored category says", () => {
    const split = splitByExactCategory(BRIDGED, "cyber-security");
    expect(split.exact.map((r) => r.id)).toEqual(["sec-eng", "soc"]);
    expect(split.firstRelaxedIndex).toBe(2);
    expect(orderByExactCategory(BRIDGED, "cyber-security").map((r) => r.id)).toEqual(["sec-eng", "soc", "relaxed"]);
  });

  it("keeps a row the predicate would reject below the line even when its category matches", () => {
    // The ladder relaxed a marketing row into a marketing list for another reason; the stamp says it is not the
    // category's row, and the stamp is the authority.
    expect(isExactCategoryRow({ category: "marketing", categoryMatch: false }, "marketing")).toBe(false);
    expect(isExactCategoryRow({ category: "marketing" }, "marketing")).toBe(true);
  });

  it("falls back to the resolved value for a row without the stamp, on every other surface", () => {
    expect(isExactCategoryRow({ category: "marketing" }, "marketing-and-growth")).toBe(true);
    expect(isExactCategoryRow({ category: "engineering" }, "cyber-security")).toBe(false);
    // No category picked: nothing is outside it.
    expect(isExactCategoryRow({ category: "engineering" }, "")).toBe(true);
  });

  it("stamps rows from the same spec the query filtered with", () => {
    const route = fs.readFileSync(path.join(__dirname, "..", "..", "..", "app", "api", "jobs", "recommended", "route.ts"), "utf8");
    expect(route).toContain("matchesCategorySpec({ category: row?.category, title: row?.title }, appliedCategorySpec)");
    expect(route).toContain('categoryFilterSpec(categoryResolution.key)');
  });
});
