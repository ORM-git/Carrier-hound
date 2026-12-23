// 23 Dec: the Category sheet reported a section's total wrongly in both directions, and the two directions have one
// cause. A section's rows PARTITION it: the null-pill row counts the jobs that carry no pill, each pill row counts the
// jobs that carry that pill, and they never overlap.
//
// - Reading the null-pill row as the total understated every section that has both halves. Academic Teaching, measured
//   live: 10,651 active rows = 3,278 with no pill + 6,493 K-12 Teaching + 880 Higher Education Teaching.
// - Reading the pills alone reported the sections that arrive with NO null-pill row as empty. Product Marketing: 439
//   rows, one pill of 439, no null-pill row.
import { describe, expect, it } from "vitest";
import { curatedTree, mergeCounts } from "@/lib/jobs/jobFunctionTaxonomy";

const sectionOf = (tree: ReturnType<typeof mergeCounts>, category: string, section: string) =>
  tree.find((c) => c.category === category)?.sections.find((s) => s.section === section);

describe("a section's total is its no-pill count plus its pills", () => {
  it("Academic Teaching: 3,278 with no pill plus 7,373 across two pills is 10,651, not 3,278", () => {
    const tree = mergeCounts(curatedTree(), [
      { category: "Education and Training", section: "Academic Teaching", pill: null, jobs: 3278 },
      { category: "Education and Training", section: "Academic Teaching", pill: "K-12 Teaching", jobs: 6493 },
      { category: "Education and Training", section: "Academic Teaching", pill: "Higher Education Teaching", jobs: 880 },
    ]);
    const section = sectionOf(tree, "Education and Training", "Academic Teaching");
    expect(section?.jobs).toBe(10651);
    // The pills keep their own counts; the section total is not a replacement for them.
    expect(section?.pills).toEqual([
      { pill: "K-12 Teaching", jobs: 6493 },
      { pill: "Higher Education Teaching", jobs: 880 },
    ]);
    // And the category carries the section total, not the no-pill half of it.
    expect(tree.find((c) => c.category === "Education and Training")?.jobs).toBe(10651);
  });

  it("Product Marketing: no null-pill row at all, so the total is its one pill of 439", () => {
    const tree = mergeCounts(curatedTree(), [
      { category: "Marketing", section: "Product Marketing", pill: "Product Marketing", jobs: 439 },
    ]);
    const section = sectionOf(tree, "Marketing", "Product Marketing");
    expect(section?.jobs).toBe(439);
    expect(tree.find((c) => c.category === "Marketing")?.jobs).toBe(439);
  });

  it("VC/PE: three pills and no null-pill row is 13", () => {
    const tree = mergeCounts(curatedTree(), [
      { category: "Finance", section: "VC/PE", pill: "Fundraising Manager", jobs: 5 },
      { category: "Finance", section: "VC/PE", pill: "Investment Partner", jobs: 5 },
      { category: "Finance", section: "VC/PE", pill: "Portfolio Operations Manager", jobs: 3 },
    ]);
    expect(sectionOf(tree, "Finance", "VC/PE")?.jobs).toBe(13);
  });

  it("a section whose rows are all no-pill is that count, with no pills to add", () => {
    const tree = mergeCounts(curatedTree(), [
      { category: "Healthcare", section: "Healthcare IT", pill: null, jobs: 40 },
    ]);
    expect(sectionOf(tree, "Healthcare", "Healthcare IT")?.jobs).toBe(40);
  });

  it("two null-pill rows for one section are the same count, not two halves to add", () => {
    const tree = mergeCounts(curatedTree(), [
      { category: "Healthcare", section: "Healthcare IT", pill: null, jobs: 40 },
      { category: "Healthcare", section: "Healthcare IT", pill: null, jobs: 40 },
      { category: "Healthcare", section: "Healthcare IT", pill: "Clinical Data Manager", jobs: 7 },
    ]);
    // MAX over the null-pill rows (they are the same count), plus the pill: 40 + 7.
    expect(sectionOf(tree, "Healthcare", "Healthcare IT")?.jobs).toBe(47);
  });

  it("a section with no rows at all is still dropped rather than shown at zero", () => {
    const tree = mergeCounts(curatedTree(), [
      { category: "Marketing", section: "Product Marketing", pill: "Product Marketing", jobs: 439 },
    ]);
    expect(sectionOf(tree, "Marketing", "Brand and Communications Marketing")).toBeUndefined();
  });
});
