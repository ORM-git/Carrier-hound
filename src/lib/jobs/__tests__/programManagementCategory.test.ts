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

/**
 * 13 Dec: the delivery family moved into program-management and the product-manager family stayed in product. Both
 * directions are asserted because the earlier version of this change moved product manager too, which would have
 * gutted Product: measured on jobs_public, product held 4,620 delivery titles and 5,743 product-manager titles.
 */
describe("the delivery family is program-management", () => {
  it.each([
    ["Program Manager", "program-management"],
    ["Technical Program Manager, Infrastructure", "program-management"],
    ["Senior Project Manager", "program-management"],
    ["Scrum Master", "program-management"],
    ["Delivery Manager, L2C, US", "program-management"],
    ["PMO Analyst", "program-management"],
    ["Project Coordinator", "program-management"],
    ["Project Lead", "program-management"],
    ["Program Lead", "program-management"],
    ["Release Train Engineer", "program-management"],
    ["Projektleiter Rechenzentrumsbau (m/w/d)", "program-management"],
    ["Projektmanager (m/w/d) für Softwareprojekte", "program-management"],
  ])("%s -> %s", (title, expected) => {
    expect(detectCategory(title, [])).toBe(expected);
  });

  it("bare tpm is delivery and technical product manager is product", () => {
    expect(detectCategory("TPM III", [])).toBe("program-management");
    expect(detectCategory("Technical Program Manager", [])).toBe("program-management");
    expect(detectCategory("Technical Product Manager", [])).toBe("product");
    expect(detectCategory("Senior Technical Product Manager", [])).toBe("product");
  });

  it("a technical word keeps a lead title out of delivery", () => {
    // 23 of the 207 project-lead titles in the corpus carry a technical word; those are engineering, not delivery.
    expect(detectCategory("Project Lead Engineer", [])).toBe("engineering");
    expect(detectCategory("Sr. Technical Project Lead (Silicon Engineering)", [])).toBe("engineering");
  });

  it("construction keeps its own project managers", () => {
    expect(detectCategory("Construction Project Manager", [])).toBe("construction-trades");
    expect(detectCategory("HVAC Construction Project Manager", [])).toBe("construction-trades");
    // A bare "Site Project Manager" is NOT construction: in the corpus those titles are 26 program-management,
    // 6 product and 3 construction-trades, so the classifier's existing 'construction' guard is the honest one and
    // widening it to 'site' would be a guess dressed as a rule.
    expect(detectCategory("Site Project Manager", [])).toBe("program-management");
  });
});

describe("the product-manager family stays product", () => {
  it.each([
    ["Product Manager", "product"],
    ["Senior Product Manager", "product"],
    ["Group Product Manager", "product"],
    ["Principal Product Manager, Technical", "product"],
    ["Product Owner", "product"],
    ["Product Lead - AI Stockbroking", "product"], // ai until 30 Dec: product lead at an AI company is a product role
    ["Head of Product", "product"],
    ["Director of Product", "product"],
    ["Product Analyst", "product"],
  ])("%s -> %s", (title, expected) => {
    expect(detectCategory(title, [])).toBe(expected);
  });

  it("a dual title is settled by the delivery branch running first, not by which word comes first", () => {
    // The five rows that made this a decision rather than a guess. A title that names a delivery role anywhere is
    // delivery, and the ids are here so the rule is not read as arbitrary.
    for (const title of [
      "Senior Technical Project Manager and Product Owner - Marketing",
      "Product Manager - PMO / Transformation",
      "Professional Delivery Manager / Product Owner (m/w/d) (Ref.Nr.: 48529)",
      "Project Manager / Product Owner - Data & Manufacturing",
      "Technical Program / Product Manager (TPM)",
    ]) {
      expect(detectCategory(title, []), title).toBe("program-management");
    }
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
