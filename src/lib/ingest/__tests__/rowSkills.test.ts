import { describe, expect, it } from "vitest";
import { rowSkillsForIngest } from "../rowSkills";

describe("row skills at ingest", () => {
  it("keeps the skills an adapter already provides, exactly as sent", () => {
    const provided = ["Rust", "Not In The Taxonomy"];
    expect(rowSkillsForIngest({ title: "Backend Engineer", description: "Python and SQL.", skills: provided })).toEqual(provided);
  });

  it("extracts from title and description when the adapter provides none", () => {
    const s = rowSkillsForIngest({
      title: "Senior Backend Engineer",
      description: "We build with Node.js, TypeScript and PostgreSQL on AWS.",
    });
    expect(s).toEqual(expect.arrayContaining(["Node.js", "TypeScript", "PostgreSQL", "AWS"]));
  });

  it("lands an empty array, not a guess, when there is no text to read", () => {
    expect(rowSkillsForIngest({ title: "Data Analyst", description: null })).toEqual([]);
    expect(rowSkillsForIngest({ title: "", description: "" })).toEqual([]);
    expect(rowSkillsForIngest({})).toEqual([]);
  });

  it("treats an empty or junk adapter array as 'no adapter skills'", () => {
    expect(rowSkillsForIngest({ title: "Data Analyst", description: "Python", skills: [] })).toContain("Python");
    expect(rowSkillsForIngest({ title: "Data Analyst", description: "Python", skills: ["", "   ", null] })).toContain("Python");
    expect(rowSkillsForIngest({ title: "Data Analyst", description: "Python", skills: "Python" })).toContain("Python");
  });

  it("carries the substring traps through the ingest path unchanged", () => {
    expect(rowSkillsForIngest({ title: "Warehouse Associate - $55-$85/hr" })).toEqual([]);
    expect(rowSkillsForIngest({ title: "Qatar Operations Manager" })).toEqual([]);
    expect(rowSkillsForIngest({ title: "Designated Hitter Coach" })).toEqual([]);
  });
});
