import { describe, expect, it } from "vitest";
import { rowSkillsForIngest } from "../rowSkills";
import { extractJobSkills } from "../../jobs/skillExtraction";

/**
 * The `titleOnly` OPTION, not the ingest default (26 Dec 2026).
 *
 * The ingest read only the title from 13 Dec, after a 50-row sample found about one in four skills wrong and every one
 * of them from body text. That trade is over: the body gates are what changed, and `rowSkillsForIngest` reads the body
 * again. The option itself stays, for a caller that must not read a body at all, and this file pins its behaviour and
 * the coverage it reports - it no longer describes what the live write path does.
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
