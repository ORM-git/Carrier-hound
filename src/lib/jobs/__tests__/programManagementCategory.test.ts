import { describe, expect, it } from "vitest";
import { detectCategory } from "../../../../scripts/utils/sanitizer";
import { relatedTitlePatterns } from "@/lib/jobs/relatedTitles";
import { FIELD_TITLE_KEYWORDS } from "@/lib/jobs/recommendations";

/**
 * Program & Project Management as its own category (ffbf210, 12 Dec), and the two places that were left behind.
 *
 * The split moved program/project/TPM/scrum/delivery/PMO terms out of the product rule and out of the product
 * category. Two things did not move with it:
 *
 *   1. "product owner" lost its rule. It is not a delivery term, so it did not go to program-management, and the
 *      product rule never named it, so it fell through to 'other' while categoryTitleFallback, occupationClassifier
 *      and jobFunctionFilter all still filed it under product. The ingest classifier was the one that was wrong.
 *   2. The related-title and recommendation keyword maps still listed program manager and project manager under
 *      product, so a program manager was expanded into, and matched against, product roles by name.
 *
 * These assert the classifier's answers directly rather than reading the rule text, because the rule is one
 * implementation and the answer is what a reader sees.
 */
describe("product owner is product, not 'other'", () => {
  it.each([
    ["Product Owner", "product"],
    ["Senior Product Owner", "product"],
    ["Product Owner - Payments", "product"],
  ])("%s -> %s", (title, expected) => {
    expect(detectCategory(title, [])).toBe(expected);
  });
});

describe("the program and project family still classifies as its own category", () => {
  it.each([
    ["Program Manager", "program-management"],
    ["Technical Program Manager, Infrastructure", "program-management"],
    ["Senior Project Manager", "program-management"],
    ["Scrum Master", "program-management"],
    ["Delivery Manager", "program-management"],
    ["PMO Analyst", "program-management"],
    ["TPM III", "program-management"],
  ])("%s -> %s", (title, expected) => {
    expect(detectCategory(title, [])).toBe(expected);
  });

  it("keeps construction's own project managers in construction", () => {
    expect(detectCategory("Construction Project Manager", [])).toBe("construction-trades");
  });

  it("keeps genuine product titles in product", () => {
    expect(detectCategory("Product Manager", [])).toBe("product");
    expect(detectCategory("Head of Product", [])).toBe("product");
  });
});

describe("related titles follow the split", () => {
  it("a program manager relates to program roles, not product ones", () => {
    const related = relatedTitlePatterns("program manager");
    expect(related).toEqual(expect.arrayContaining(["project manager", "scrum master"]));
    expect(related).not.toContain("product owner");
    expect(related).not.toContain("product manager");
  });

  it("a product manager still relates to product roles, including the product owner", () => {
    const related = relatedTitlePatterns("product manager");
    expect(related).toEqual(expect.arrayContaining(["product owner"]));
    expect(related).not.toContain("program manager");
  });
});

describe("recommendation keywords follow the split", () => {
  it("product no longer matches program or project managers by name", () => {
    for (const term of ["program manager", "project manager", "technical program"]) {
      expect(FIELD_TITLE_KEYWORDS.product).not.toContain(term);
    }
    expect(FIELD_TITLE_KEYWORDS.product).toEqual(expect.arrayContaining(["product manager", "product owner"]));
  });

  it("program-management carries the terms that moved", () => {
    expect(FIELD_TITLE_KEYWORDS["program-management"]).toEqual(
      expect.arrayContaining(["program manager", "project manager", "technical program", "scrum master"])
    );
  });
});
