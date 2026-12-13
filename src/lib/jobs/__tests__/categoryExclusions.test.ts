import { describe, expect, it } from "vitest";

import {
  categoryFilterNotClause,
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
    expect(matchesCategorySpec({ category: "other", title: "Warehouse Installer" }, spec)).toBe(false);
    expect(matchesCategorySpec({ category: "other", title: "Sales Manager Freight Forwarding" }, spec)).toBe(false);
    expect(matchesCategorySpec({ category: "other", title: "Sr. Inventory Accountant" }, spec)).toBe(false);
    expect(matchesCategorySpec({ category: "other", title: "Material Flow Engineer (Warehouse Design)" }, spec)).toBe(false);
  });

  it("never refuses a row whose stored value is the chip's own", () => {
    const spec = categoryFilterSpec("logistics", true)!;
    // a stored logistics row keeps its place whatever its title says: the exclusion is a title-match rule
    expect(matchesCategorySpec({ category: "logistics", title: "Warehouse Installer" }, spec)).toBe(true);
  });

  it("expresses the exclusions as one top-level NOT pattern, and null when there are none", () => {
    const logistics = categoryFilterNotClause(categoryFilterSpec("logistics", true)!);
    expect(logistics).toBe(String.raw`\y(engineer|engineering|developer|architect|programmer|software|devops|scientist|sales|account executive|account manager|business development|accountant|accounting|auditor|controller|bookkeeper|installer|mechanic|welder|electrician|driver|cdl|laborer|labourer)\y`);
    expect(categoryFilterNotClause(categoryFilterSpec("data", true)!)).toBeNull();
  });

  it("counts what the feed would return: the count and the page agree on the exclusions", () => {
    const rows = [
      { category: "other", title: "Inventory Control Supervisor" },
      { category: "other", title: "Warehouse Installer" },
      { category: "logistics", title: "Warehouse Installer" },
    ];
    const spec = categoryFilterSpec("logistics", true)!;
    const counts = countCategories(rows, ["logistics"], true);
    const naive = rows.filter((row) => matchesCategorySpec(row, spec)).length;
    expect(counts.logistics).toBe(naive);
    expect(counts.logistics).toBe(2);
  });
});
