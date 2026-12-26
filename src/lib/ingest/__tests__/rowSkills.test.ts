import { describe, expect, it } from "vitest";
import { rowSkillsForIngest } from "../rowSkills";

describe("row skills at ingest", () => {
  it("keeps the skills an adapter already provides, exactly as sent", () => {
    const provided = ["Rust", "Not In The Taxonomy"];
    expect(rowSkillsForIngest({ title: "Backend Engineer", description: "Python and SQL.", skills: provided })).toEqual(provided);
  });

  /**
   * Changed 26 Dec 2026: the live path reads the body again.
   *
   * It was title-only from 13 Dec because the body extractor then wrote about one skill in four wrong, and every wrong
   * one came from body text. The gates that make the body safe are what changed (boilerplate page, ordinary-word,
   * employer mention, field gate), so the two failures that caused the narrowing are kept here as regressions: they
   * must stay out while the stack a real posting names comes in.
   */
  it("reads the body when the adapter provides none, and keeps the two body-text regressions out", () => {
    const s = rowSkillsForIngest({
      title: "Senior Backend Engineer",
      description: "We build with Node.js, TypeScript and PostgreSQL on AWS.",
    });
    // The same row the 13 Dec cell asserted must yield NOTHING. Inverting it is the statement of the reversal, and it
    // is its own positive control: four real skills the body names, none of them inferred.
    for (const skill of ["Node.js", "TypeScript", "PostgreSQL", "AWS"]) expect(s, skill).toContain(skill);
    expect(rowSkillsForIngest({ title: "Senior Node.js Engineer", description: "We build things." })).toContain("Node.js");

    const blurb = rowSkillsForIngest({
      title: "Behavior Technician",
      description: "Empower Behavior Solutions is a caring company. We process every payment through our own payroll partner.",
    });
    expect(blurb).not.toContain("Payroll");

    const product = rowSkillsForIngest({
      title: "Business Development Representative",
      description: "Dataiku is the Platform for AI Success, using machine learning to orchestrate enterprise data.",
    });
    expect(product).not.toContain("Machine Learning");
  });

  it("lands an empty array, not a guess, when there is no text to read", () => {
    expect(rowSkillsForIngest({ title: "Data Analyst", description: null })).toEqual([]);
    expect(rowSkillsForIngest({ title: "", description: "" })).toEqual([]);
    expect(rowSkillsForIngest({})).toEqual([]);
  });

  it("treats an empty or junk adapter array as 'no adapter skills'", () => {
    // The fallback reads the title AND the body; this fixture has no body, so Python is in the title and that is the
    // whole of the evidence either way.
    expect(rowSkillsForIngest({ title: "Python Data Analyst", description: null, skills: [] })).toContain("Python");
    expect(rowSkillsForIngest({ title: "Python Data Analyst", description: null, skills: ["", "   ", null] })).toContain("Python");
    expect(rowSkillsForIngest({ title: "Python Data Analyst", description: null, skills: "Python" })).toContain("Python");
  });

  it("carries the substring traps through the ingest path unchanged", () => {
    expect(rowSkillsForIngest({ title: "Warehouse Associate - $55-$85/hr" })).toEqual([]);
    expect(rowSkillsForIngest({ title: "Qatar Operations Manager" })).toEqual([]);
    expect(rowSkillsForIngest({ title: "Designated Hitter Coach" })).toEqual([]);
  });
});
