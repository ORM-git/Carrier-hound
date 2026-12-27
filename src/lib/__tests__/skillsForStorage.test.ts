import { describe, expect, it } from "vitest";
import { normalizeStoredProfile, skillsForStorage } from "../onboarding/resumeProfile";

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

/**
 * One document, one stored shape (22 Dec 2026).
 *
 * The same resume stored "AWS (ECS, S3, Lambda)" as one skill when it was uploaded through today's path, and as
 * "AWS (ECS, S3" beside "Lambda)" - 21 skills where the whole version is 20 - when it went through the older one. The
 * parse side has read a parenthesised list whole since 21 Dec; these cells pin the storage cleaner to the same rule,
 * which is the half that writes and re-reads the row.
 */
describe("a parenthesised skill list is stored as one skill, whichever path writes it", () => {
  it("keeps the exact string whole", () => {
    expect(skillsForStorage(["AWS (ECS, S3, Lambda)"])).toEqual(["AWS (ECS, S3, Lambda)"]);
  });

  it("does not cut at a comma inside brackets, and still splits one outside them", () => {
    expect(skillsForStorage(["Python (NumPy, Pandas)", "SQL (PostgreSQL, MySQL)"])).toEqual([
      "Python (NumPy, Pandas)",
      "SQL (PostgreSQL, MySQL)",
    ]);
    // The control: a comma at depth 0 is still two skills, so the rule above is brackets, not "never split".
    expect(skillsForStorage(["Python, SQL"])).toEqual(["Python", "SQL"]);
  });

  it("puts back the two halves the older path stored apart", () => {
    expect(skillsForStorage(["AWS (ECS, S3", "Lambda)"])).toEqual(["AWS (ECS, S3, Lambda)"]);
  });

  it("loses only the stray bracket when the opener is already gone", () => {
    expect(skillsForStorage(["Lambda)"])).toEqual(["Lambda"]);
  });

  it("cleans a stored row the same way when it is read back", () => {
    const row = normalizeStoredProfile({ skills: ["AWS (ECS, S3", "Lambda)", "Docker"], jobTitles: [], preferredRoles: [] });
    expect(row?.skills).toEqual(["AWS (ECS, S3, Lambda)", "Docker"]);
  });
});
