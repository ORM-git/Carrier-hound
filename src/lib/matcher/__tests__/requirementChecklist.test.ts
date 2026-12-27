import { describe, it, expect } from "vitest";
import { buildRequirementChecklist, skillsNamedIn } from "@/lib/matcher/requirementChecklist";

const JOB_SKILLS = ["React", "TypeScript", "Node.js", "Go", "AWS"];
const CANDIDATE = ["react", "typescript", "node"];

describe("skillsNamedIn", () => {
  it("finds the posting's skills as whole tokens", () => {
    expect(skillsNamedIn("Strong React and TypeScript experience", JOB_SKILLS)).toEqual(["React", "TypeScript"]);
  });

  it("does not find a skill inside a longer word", () => {
    // "Go" is not in "Google", and "React" is not in "Reactive".
    expect(skillsNamedIn("Experience with Google Cloud and Reactive systems", JOB_SKILLS)).toEqual([]);
  });

  it("handles a skill with punctuation", () => {
    expect(skillsNamedIn("Node.js services on AWS", JOB_SKILLS)).toEqual(["Node.js", "AWS"]);
  });
});

describe("buildRequirementChecklist", () => {
  it("ticks a requirement the resume covers", () => {
    const [check] = buildRequirementChecklist(["5+ years of React and TypeScript"], JOB_SKILLS, CANDIDATE);
    expect(check.verdict).toBe("match");
    expect(check.matched).toEqual(["React", "TypeScript"]);
    expect(check.missing).toEqual([]);
  });

  it("crosses a requirement the resume does not cover, and names what is missing", () => {
    const [check] = buildRequirementChecklist(["Production Go and AWS experience"], JOB_SKILLS, CANDIDATE);
    expect(check.verdict).toBe("gap");
    expect(check.missing).toEqual(["Go", "AWS"]);
    expect(check.matched).toEqual([]);
  });

  it("crosses a half-covered requirement rather than ticking it", () => {
    // Some of it is met, some is not: a tick would claim the whole requirement.
    const [check] = buildRequirementChecklist(["React plus AWS"], JOB_SKILLS, CANDIDATE);
    expect(check.verdict).toBe("gap");
    expect(check.matched).toEqual(["React"]);
    expect(check.missing).toEqual(["AWS"]);
  });

  it("is unknown, not crossed, when the requirement names no skill the posting declared", () => {
    // "Leadership" is not a skill on this posting, so there is nothing honest to check.
    const [check] = buildRequirementChecklist(["Proven leadership of distributed teams"], JOB_SKILLS, CANDIDATE);
    expect(check.verdict).toBe("unknown");
    expect(check.matched).toEqual([]);
    expect(check.missing).toEqual([]);
  });

  it("keeps the posting's order and one entry per requirement", () => {
    const checks = buildRequirementChecklist(
      ["React experience", "Leadership", "Go services"],
      JOB_SKILLS,
      CANDIDATE
    );
    expect(checks.map((c) => c.verdict)).toEqual(["match", "unknown", "gap"]);
    expect(checks.map((c) => c.text)).toEqual(["React experience", "Leadership", "Go services"]);
  });

  it("treats an empty resume as gaps for every named skill, never as matches", () => {
    const [check] = buildRequirementChecklist(["React"], JOB_SKILLS, []);
    expect(check.verdict).toBe("gap");
    expect(check.missing).toEqual(["React"]);
  });
});
