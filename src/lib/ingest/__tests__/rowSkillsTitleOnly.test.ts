import { describe, expect, it } from "vitest";
import { rowSkillsForIngest } from "../rowSkills";
import { extractJobSkills } from "../../jobs/skillExtraction";

/**
 * The live write path writes only what the title supports (13 Dec 2026).
 *
 * Measured on 50 rows written by the full extractor: about one in four skills wrong, every one from body text. The
 * skills filter is live, so a wrong skill excludes a job a reader should have seen. Thin and precise beats full and
 * wrong until the body classifier is fixed.
 */
describe("rowSkillsForIngest", () => {
  it("keeps a skill the title supports", () => {
    expect(rowSkillsForIngest({ title: "Senior React Developer", description: "Acme builds tools for teams." })).toContain("React");
  });

  it("does not take a skill from a company blurb", () => {
    const skills = rowSkillsForIngest({
      title: "Behavior Technician",
      description: "Empower Behavior Solutions is a caring company. We process every payment through our own payroll partner.",
    });
    expect(skills).not.toContain("Payroll");
  });

  it("does not take a skill from a product description", () => {
    const skills = rowSkillsForIngest({
      title: "Business Development Representative",
      description: "Dataiku is the Platform for AI Success, using machine learning to orchestrate enterprise data.",
    });
    expect(skills).not.toContain("Machine Learning");
  });

  it("still keeps skills an adapter provides as its own data", () => {
    expect(rowSkillsForIngest({ title: "Engineer", description: "no text", skills: ["COBOL"] })).toEqual(["COBOL"]);
  });

  it("writes an empty array rather than a guess when nothing supports a skill", () => {
    expect(rowSkillsForIngest({ title: "Venue Manager", description: "Convene Rathbone opens in Spring 2027 in the West End." })).toEqual([]);
  });

  it("reports the body it did not read, so the coverage trade is a number", () => {
    const text = "We process every payment through our own payroll partner and we are a caring company.";
    const withBody = extractJobSkills({ title: "Behavior Technician", description: text });
    const titleOnly = extractJobSkills({ title: "Behavior Technician", description: text }, { titleOnly: true });
    expect(withBody.skippedDescriptionChars).toBe(0);
    expect(titleOnly.skippedDescriptionChars).toBe(text.length);
    expect(titleOnly.descriptionChars).toBe(text.length); // available, not read
  });
});
