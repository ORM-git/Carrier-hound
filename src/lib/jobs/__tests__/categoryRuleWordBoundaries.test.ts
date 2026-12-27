import { describe, it, expect } from "vitest";
import { detectCategory } from "../../../../scripts/utils/sanitizer";

/**
 * Owner, 11 Dec: the same defect as the hr branch, in three more branches. Each tested a bare `includes` on a short
 * token, so it matched inside other words. Whole-word now, with the real titles as fixtures.
 */
describe("ingest category rule: qa, data and design are whole words", () => {
  it("no longer files Qatar as qa-testing", () => {
    expect(detectCategory("Qatar Operations Manager")).toBe("operations");
  });

  it("no longer files Metadata as data", () => {
    expect(detectCategory("Metadata Specialist")).not.toBe("data");
  });

  it("no longer files Designated and Designed as design", () => {
    expect(detectCategory("Designated Hitter Coach")).not.toBe("design");
    expect(detectCategory("Designed Structures Engineer")).toBe("engineering");
  });

  it("still files real QA, data and design roles under their category", () => {
    for (const t of ["QA Engineer", "QA Analyst", "QAs Wanted", "Quality Assurance Lead"]) {
      expect(detectCategory(t), t).toBe("qa-testing");
    }
    for (const t of ["Data Engineer", "Data Analyst", "Big Data Architect", "BI Analyst"]) {
      expect(detectCategory(t), t).toBe("data");
    }
    // \bdesign\b alone does not reach "Designer", so the -er form is spelled out in the rule.
    for (const t of ["Graphic Designer", "Senior Designer", "Product Design Lead", "UX Researcher"]) {
      expect(detectCategory(t), t).toBe("design");
    }
    // "UI Developer" is engineering on main since 15 Dec (designEngineeringRole: a title that names an engineering
    // role is an engineering role, measured at 187 active design rows), so it is not asserted as design here. The
    // whole-word rule above is what this file pins; the engineering guard is main's later decision and is kept.
    expect(detectCategory("UI Developer")).toBe("engineering");
  });
});
