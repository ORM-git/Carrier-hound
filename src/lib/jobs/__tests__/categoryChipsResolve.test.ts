// Owner, 11 Dec: choosing Engineering & Software stops the list after three cards. The stopping itself is the
// continuation work (#1789). This is the other half, and the one that belongs to category resolution: a chip must
// never resolve to nothing. A value that resolves to no category used to fall through to a wildcard substring and
// answer an empty 200, which reads to the reader as "no jobs here" - the same class of lie as an end-of-list line
// on a list that is not finished. Either a value names real categories, or the route answers 400.
import { describe, expect, it } from "vitest";
import { resolveCategoryParam } from "@/lib/jobs/categoryParam";
import { CANONICAL_CATEGORIES } from "@/lib/taxonomy";

// The UI sends slugified display names ("Marketing & Growth" arrives as "marketing-and-growth").
const slugify = (label: string) =>
  label
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

// The chips the filter bar and the phone sheet actually offer (PhoneVideoFilters CATEGORIES), plus the values the
// job-function picker writes. Kept as literals on purpose: this is the surface a reader clicks.
const CHIP_VALUES = [
  "ai", "engineering", "product", "design", "data", "marketing", "sales", "operations", "finance",
  "healthcare", "legal", "customer-support", "education", "marketing-and-growth", "engineering-and-software",
];

describe("a category chip never resolves to nothing", () => {
  it("resolves every chip value the UI offers", () => {
    for (const value of CHIP_VALUES) {
      const r = resolveCategoryParam(value);
      expect(["resolved", "special"], `${value} must name a category, got ${r.kind}`).toContain(r.kind);
      if (r.kind === "resolved") {
        expect(r.values.length, `${value} must expand to at least one value`).toBeGreaterThan(0);
        for (const v of r.values) expect(v, `${value} -> ${v}`).toMatch(/^[a-z0-9-]+$/);
      }
    }
  });

  it("resolves every canonical category's own display name", () => {
    for (const cat of CANONICAL_CATEGORIES) {
      for (const label of [cat.name, slugify(cat.name)]) {
        const r = resolveCategoryParam(label);
        expect(r.kind, `${label} (${cat.slug}) must resolve`).toBe("resolved");
        if (r.kind === "resolved") expect(r.values).toContain(cat.slug);
      }
    }
  });

  it("the Engineering & Software chip resolves to real categories, not to a wildcard", () => {
    const r = resolveCategoryParam("engineering");
    expect(r.kind).toBe("resolved");
    if (r.kind === "resolved") {
      expect(r.key).toBe("software");
      expect(r.values.length).toBeGreaterThan(0);
    }
  });

  it("an unknown value is unknown, so the route answers 400 instead of an empty list", () => {
    expect(resolveCategoryParam("not-a-category").kind).toBe("unknown");
  });
});
