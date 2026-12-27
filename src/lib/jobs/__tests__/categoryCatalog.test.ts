// Owner report, 12 Dec: the drawer offered 18 categories and none was Data, while the feed's top card was tagged
// Data. The list now comes from the data, and both surfaces read the same one.
import { describe, expect, it } from "vitest";
import { buildCategoryCatalog, categoryLabel, otherCategoryIds } from "../categoryCatalog";

const counts = {
  engineering: 2249, other: 1128, sales: 552, devops: 478, ai: 467, design: 303, product: 249,
  finance: 236, data: 221, marketing: 214, "qa-testing": 120, hr: 112, operations: 92,
  "customer-support": 66, hospitality: 63, logistics: 24, legal: 15, "construction-trades": 15,
  writing: 8, education: 7, healthcare: 6, retail: 1,
};

describe("category list from the data", () => {
  const catalog = buildCategoryCatalog(counts);
  const ids = catalog.map((o) => o.id);

  it("offers Data, the category the static drawer could not represent", () => {
    expect(ids).toContain("data");
    expect(catalog.find((o) => o.id === "data")).toEqual({ id: "data", label: "Data Science & Analytics", count: 221 });
  });

  it("offers every category that has jobs, and no empty one", () => {
    expect(ids.filter((id) => id !== "other").sort()).toEqual(Object.keys(counts).filter((k) => k !== "other").sort());
    expect(buildCategoryCatalog({ ...counts, emptycat: 0 }).map((o) => o.id)).not.toContain("emptycat");
  });

  it("a settled label is kept; a value the UI never labelled gets the taxonomy's name", () => {
    // Owner settled these on 5 Dec; this list must not rename them.
    expect(categoryLabel("engineering")).toBe("Engineering & Software");
    expect(categoryLabel("construction-trades")).toBe("Construction & Skilled Trades");
    // Data already had a label; what it never had was an OPTION. The list comes from the data now, so it appears.
    expect(categoryLabel("data")).toBe("Data Science & Analytics");
    expect(categoryLabel("ai")).toBe("AI & Machine Learning");
  });

  it("a value the taxonomy has never heard of still gets a readable option", () => {
    const withNew = buildCategoryCatalog({ ...counts, "quantum-farming": 4 });
    expect(withNew.find((o) => o.id === "quantum-farming")?.label).toBe("Quantum Farming");
  });

  it("is ordered by how many jobs sit behind each one, and Other is always last", () => {
    expect(catalog[0].id).toBe("engineering");
    expect(catalog[catalog.length - 1].id).toBe("other");
    const countsInOrder = catalog.slice(0, -1).map((o) => o.count);
    expect([...countsInOrder].sort((a, b) => b - a)).toEqual(countsInOrder);
  });

  it("Other stays available with no jobs behind it, because it is the remainder", () => {
    const onlyOther = buildCategoryCatalog({ other: 0 });
    expect(onlyOther).toEqual([{ id: "other", label: "Other", count: 0 }]);
  });

  it("Other's filter value covers anything the list does not represent", () => {
    expect(otherCategoryIds(catalog, ["data", "engineering", "brand-new"])).toEqual(["other", "brand-new"]);
  });
});
