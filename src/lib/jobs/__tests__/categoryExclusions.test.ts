import { describe, expect, it } from "vitest";

import {
  categoryFilterNotClause,
  categoryFilterOrClause,
  categoryFilterSpec,
  countCategories,
  matchesCategorySpec,
} from "@/lib/jobs/categoryTitleFallback";

describe("a chip refuses the occupations its terms cannot help matching", () => {
  it("keeps a supply-chain word when the card's occupation is logistics", () => {
    const spec = categoryFilterSpec("logistics", true)!;
    expect(matchesCategorySpec({ category: "other", title: "Inventory Control Supervisor" }, spec)).toBe(true);
    expect(matchesCategorySpec({ category: "other", title: "Procurement Manager" }, spec)).toBe(true);
    expect(matchesCategorySpec({ category: "other", title: "Warehouse Supervisor" }, spec)).toBe(true);
  });

  it("drops the same word when the card's occupation is something else", () => {
    const spec = categoryFilterSpec("logistics", true)!;
    expect(matchesCategorySpec({ category: "other", title: "Freight Sales Manager" }, spec)).toBe(false);
    expect(matchesCategorySpec({ category: "other", title: "Sales Manager Freight Forwarding" }, spec)).toBe(false);
    expect(matchesCategorySpec({ category: "other", title: "Sr. Inventory Accountant" }, spec)).toBe(false);
    expect(matchesCategorySpec({ category: "other", title: "Material Flow Engineer (Warehouse Design)" }, spec)).toBe(false);
  });

  it("never refuses a row whose stored value is the chip's own", () => {
    const spec = categoryFilterSpec("logistics", true)!;
    // a stored logistics row keeps its place whatever its title says: the exclusion is a title-match rule
    expect(matchesCategorySpec({ category: "logistics", title: "Freight Sales Manager" }, spec)).toBe(true);
  });

  it("expresses the exclusions as one alternation, and null when there are none", () => {
    const logistics = categoryFilterNotClause(categoryFilterSpec("logistics", true)!)!;
    // The shape, not the whole string: the list is measured and will change, and a test that pins every word turns
    // every gate result into a test edit. What must not change is that the refusals are one alternation, and that the
    // words which refuse real logistics roles stay out of it.
    expect(logistics.startsWith("\\y(")).toBe(true);
    expect(logistics.endsWith(")\\y")).toBe(true);
    expect(logistics).toContain("engineer");
    expect(logistics).toContain("sales");
    for (const refused of ["operator", "technician", "controller", "cdl"]) {
      expect(logistics, `${refused} refuses a real logistics role`).not.toContain(`|${refused}|`);
    }
    expect(categoryFilterNotClause(categoryFilterSpec("data", true)!)).toBeNull();
  });

  it("puts the refusal inside the title branch, so it cannot remove a stored-category row", () => {
    const spec = categoryFilterSpec("logistics", true)!;
    const clause = categoryFilterOrClause(spec);
    // The refusal is nested in each title branch and nowhere else: a top-level `.not()` ANDs to the whole OR, which
    // removed rows stored as logistics whose title happened to carry a refused word while the twin kept them.
    // 22 Dec 2026: one alternation with the refusal hoisted out of it - (t1∧¬R)∨(t2∧¬R) = (t1∨t2)∧¬R. The property
    // this cell exists for is unchanged and still asserted below: the refusal lives inside the title branch and nowhere
    // else, so it cannot remove a row whose stored category is the chip's own.
    expect(clause).toContain("and(title.imatch.\\y(");
    expect(clause).toContain(",title.not.imatch.\\y(");
    expect(clause).not.toContain("category.not");
    for (const value of spec.categories) expect(clause).toContain(`category.eq.${value}`);
    // and the twin agrees with that shape: the stored row survives whatever its title says
    expect(matchesCategorySpec({ category: "logistics", title: "Truck Driver" }, spec)).toBe(true);
  });

  it("counts what the feed would return: the count and the page agree on the exclusions", () => {
    const rows = [
      { category: "other", title: "Inventory Control Supervisor" },
      { category: "other", title: "Freight Sales Manager" },
      { category: "logistics", title: "Freight Sales Manager" },
    ];
    const spec = categoryFilterSpec("logistics", true)!;
    const counts = countCategories(rows, ["logistics"], true);
    const naive = rows.filter((row) => matchesCategorySpec(row, spec)).length;
    expect(counts.logistics).toBe(naive);
    expect(counts.logistics).toBe(2);
  });
});
