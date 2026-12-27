// The picker and the taxonomy speak different vocabularies, and the strip used to label a pick with the picker's map
// after resolving it into the taxonomy's: "?category=ai" resolves to the canonical "ai-ml", the map has no "ai-ml",
// so the reader saw the raw slug. These cases hold each step of the order and the two that must not move.
import { describe, expect, it } from "vitest";
import { categoryPickLabel } from "@/lib/jobs/jobFunctions";

describe("the words a category pick wears", () => {
  it("labels the picker's own value with the picker's wording", () => {
    expect(categoryPickLabel("ai")).toBe("AI & Machine Learning");
    expect(categoryPickLabel("engineering")).toBe("Engineering & Software");
    expect(categoryPickLabel("data")).toBe("Data Science & Analytics");
  });

  it("labels an alias by the canonical's picker wording", () => {
    expect(categoryPickLabel("ml")).toBe("AI & Machine Learning");
    // "data-science" is an alias of the canonical data-analytics, which the picker's map does not carry, so the label
    // is the taxonomy's name rather than the picker's wording for the "data" value. Both are human words; neither is
    // the raw slug, which is the whole point.
    expect(categoryPickLabel("data-science")).toBe("Data & Analytics");
  });

  it("labels a canonical slug the picker's map does not carry with the taxonomy's name", () => {
    // 24 of the 25 canonical slugs are absent from the picker's map, which is why the fallback cannot be per-value.
    expect(categoryPickLabel("ai-ml")).toBe("AI & Machine Learning");
    expect(categoryPickLabel("data-analytics")).toBe("Data & Analytics");
    expect(categoryPickLabel("mobile-dev")).toBe("Mobile Development (iOS/Android)");
  });

  it("keeps the label a value already has", () => {
    expect(categoryPickLabel("writing")).toBe("Writing & Content Creation");
    expect(categoryPickLabel("design")).toBe("Design & UX");
  });

  it("leaves a value the taxonomy does not know exactly as it arrived", () => {
    expect(categoryPickLabel("not-a-category")).toBe("not-a-category");
  });

  it("returns nothing for no pick, and never a prototype key", () => {
    expect(categoryPickLabel("")).toBe("");
    expect(categoryPickLabel(null)).toBe("");
    expect(categoryPickLabel("__proto__")).toBe("__proto__");
  });
});
