import { describe, it, expect } from "vitest";
import { resolveCategoryParam } from "@/lib/jobs/categoryParam";
import { resolveCategorySlug } from "@/lib/taxonomy";

// The UI sends slugified DISPLAY names: the chip labelled "Marketing & Growth" arrives as "marketing-and-growth",
// while the taxonomy's slug is "marketing". Before this, that value fell through to `category ILIKE '%value%' OR
// title ILIKE '%value%'` and matched almost nothing (7 rows, 0 with country IN + full-time), which reads as "no jobs".

describe("resolveCategorySlug: slug, then display name, then alias", () => {
  it("resolves the slugified display name to the taxonomy slug", () => {
    expect(resolveCategorySlug("marketing-and-growth")).toBe("marketing");
    expect(resolveCategorySlug("Marketing & Growth")).toBe("marketing");
    expect(resolveCategorySlug("MARKETING_AND_GROWTH")).toBe("marketing");
    expect(resolveCategorySlug("  marketing & growth  ")).toBe("marketing");
  });
  it("resolves the slug and its aliases to the same value", () => {
    for (const v of ["marketing", "growth", "growth-marketing", "product-marketing", "seo", "content-marketing"]) {
      expect(resolveCategorySlug(v), v).toBe("marketing");
    }
  });
  it("resolves other display names that the UI slugifies", () => {
    expect(resolveCategorySlug("ai-and-machine-learning")).toBe("ai-ml");
    expect(resolveCategorySlug("data-and-analytics")).toBe("data-analytics");
    expect(resolveCategorySlug("product-and-ui-ux-design")).toBe("design");
    expect(resolveCategorySlug("finance-and-accounting")).toBe("finance");
  });
  it("keeps the historical alias behaviour", () => {
    expect(resolveCategorySlug("engineering")).toBe("software");
    expect(resolveCategorySlug("ai")).toBe("ai-ml");
    expect(resolveCategorySlug("data")).toBe("data-analytics");
  });
  it("returns null for something that is not a category", () => {
    expect(resolveCategorySlug("not-a-category")).toBeNull();
    expect(resolveCategorySlug("")).toBeNull();
  });
});

describe("resolveCategoryParam: special keys, resolved values, unknown", () => {
  it("passes the route-level filter keys through untouched", () => {
    for (const k of ["trending", "tech", "internships", "remote", "fresher"]) {
      expect(resolveCategoryParam(k)).toEqual({ kind: "special", key: k });
    }
  });
  it("treats empty and 'all' as no category", () => {
    expect(resolveCategoryParam("").kind).toBe("all");
    expect(resolveCategoryParam("all").kind).toBe("all");
  });
  it("a resolved category carries the exact values to filter on", () => {
    const r = resolveCategoryParam("marketing-and-growth");
    expect(r.kind).toBe("resolved");
    if (r.kind === "resolved") {
      expect(r.key).toBe("marketing");
      expect(r.values).toContain("marketing");
      // every value is a real category value, never a wildcard
      for (const v of r.values) expect(v).toMatch(/^[a-z0-9-]+$/);
    }
  });
  it("an unrecognised value is unknown, not silently empty", () => {
    expect(resolveCategoryParam("not-a-category").kind).toBe("unknown");
  });
});
