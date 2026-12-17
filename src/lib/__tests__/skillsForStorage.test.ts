import { describe, expect, it } from "vitest";
import { skillsForStorage } from "../onboarding/resumeProfile";

/**
 * The write side of the debris fix, for the door the read cleaner does not cover.
 *
 * candidate_profiles is written by the Resume page and read by the ranker through profileFromCandidateRow, which
 * trims and dedupes but never cleans. So a list written there is scored as stored, and the only place to stop debris
 * reaching the scorer is before the row is written.
 *
 * The governing rule is "better skills, not fewer": nothing is dropped for being short or unfamiliar, only the parts
 * that are structurally incomplete or not a skill at all.
 */
describe("a skills list is cleaned before it is stored", () => {
  it("strips a label, a bullet and a stray full stop without losing the skill", () => {
    expect(skillsForStorage(["Languages: Java", "• Python", "HTML5/CSS3.", "REST APIs."])).toEqual([
      "Java",
      "Python",
      "HTML5/CSS3",
      "REST APIs",
    ]);
  });

  it("joins a broken word and an unclosed bracket to the item they continue into", () => {
    expect(skillsForStorage(["Google Cloud Plat-", "form (GCP)."])).toEqual(["Google Cloud Platform (GCP)"]);
    expect(skillsForStorage(["SQL (PostgreSQL", "MySQL)"])).toEqual(["SQL (PostgreSQL, MySQL)"]);
  });

  it("drops the duplicate a label leaves behind, keeping the first spelling", () => {
    expect(skillsForStorage(["Languages: Java", "Java", "java"])).toEqual(["Java"]);
  });

  it("leaves a clean list exactly as it was written", () => {
    const clean = ["React", "Node.js", "TypeScript", "FastAPI", "PostgreSQL"];
    expect(skillsForStorage(clean)).toEqual(clean);
  });

  it("never drops a skill for being short or unfamiliar", () => {
    const short = ["C++", "Go", "R", ".NET", "C#", "SQL", "Git", "Zig"];
    expect(skillsForStorage(short)).toEqual(short);
  });

  it("keeps a name with punctuation inside it", () => {
    const odd = ["Node.js", "Next.js", "ci/cd", "ASP.NET Core", "socket.io"];
    expect(skillsForStorage(odd)).toEqual(odd);
  });

  it("returns an empty list for anything that is not a list of strings", () => {
    expect(skillsForStorage(undefined)).toEqual([]);
    expect(skillsForStorage(null)).toEqual([]);
    expect(skillsForStorage("React, Node.js")).toEqual([]);
    expect(skillsForStorage([1, 2, null, {}])).toEqual([]);
    expect(skillsForStorage(["React", 3, null, "Node.js"])).toEqual(["React", "Node.js"]);
  });

  it("caps the list at the profile limit", () => {
    const many = Array.from({ length: 60 }, (_, i) => `Skill ${i}`);
    expect(skillsForStorage(many)).toHaveLength(40);
  });

  it("drops an item that is only punctuation or a section heading", () => {
    expect(skillsForStorage(["---", "•", "Skills", "React"])).toEqual(["React"]);
  });
});
