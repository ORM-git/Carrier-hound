import { describe, expect, it } from "vitest";
import { rowSkillsForIngest } from "../rowSkills";

describe("row skills at ingest", () => {
  it("keeps the skills an adapter already provides, exactly as sent", () => {
    const provided = ["Rust", "Not In The Taxonomy"];
    expect(rowSkillsForIngest({ title: "Backend Engineer", description: "Python and SQL.", skills: provided })).toEqual(provided);
  });

  /**
   * Changed 13 Dec 2026: the live path reads the title only.
   *
   * A 50-row sample of what this path had written found about one in four skills wrong, and every wrong one came from
   * body text - a company blurb, a product description, or a neighbouring function. The skills filter is live, so a
   * wrong skill excludes a job a reader should have seen. This asserts the deliberate narrowing rather than the old
   * behaviour: the body's skills are no longer written, and the title's still are.
   */
  it("extracts from the title when the adapter provides none, and leaves the body unread", () => {
    const s = rowSkillsForIngest({
      title: "Senior Backend Engineer",
      description: "We build with Node.js, TypeScript and PostgreSQL on AWS.",
    });
    expect(s).toEqual([]);
    expect(rowSkillsForIngest({ title: "Senior Node.js Engineer", description: "We build things." })).toContain("Node.js");
  });

  it("lands an empty array, not a guess, when there is no text to read", () => {
    expect(rowSkillsForIngest({ title: "Data Analyst", description: null })).toEqual([]);
    expect(rowSkillsForIngest({ title: "", description: "" })).toEqual([]);
    expect(rowSkillsForIngest({})).toEqual([]);
  });

  it("treats an empty or junk adapter array as 'no adapter skills'", () => {
    // The fallback is the title now, so the fixture puts Python where the path still reads it.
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
