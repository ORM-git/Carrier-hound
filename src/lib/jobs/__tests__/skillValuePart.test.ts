import { describe, expect, it } from "vitest";
import { skillValuePart } from "../skillKey";
import { scoreJobRecommendation } from "../recommendations";

/**
 * Owner report 16 Dec: a resume can carry its skills under its own headings, and the parser keeps the line as written.
 * Matching compared the whole string, so "Frameworks & Libraries: React" never matched a posting that says React.
 * The value part is what matching reads; the stored string is untouched, and the field classifier still reads it.
 */
describe("skillValuePart", () => {
  it("reduces a labelled item to its value", () => {
    expect(skillValuePart("Frameworks & Libraries: React")).toBe("React");
    expect(skillValuePart("Tooling & DevOps: Git/GitHub")).toBe("Git/GitHub");
    expect(skillValuePart("Languages: Java")).toBe("Java");
    expect(skillValuePart("Technical Skills: Languages: Java")).toBe("Java");
  });

  it("leaves an unlabelled skill alone, including one with a real colon-free name", () => {
    expect(skillValuePart("React")).toBe("React");
    expect(skillValuePart("Node.js")).toBe("Node.js");
    expect(skillValuePart("CI/CD")).toBe("CI/CD");
    expect(skillValuePart("")).toBe("");
    expect(skillValuePart(null)).toBe("");
    expect(skillValuePart(42)).toBe("");
  });

  it("does not treat a long sentence before a colon as a label", () => {
    const long = "Built and shipped a design system used across six product teams: React";
    expect(skillValuePart(long)).toBe(long);
  });
});

describe("a labelled skill matches the posting", () => {
  const job = {
    id: "j1",
    title: "Senior Software Engineer",
    description: "We build with React, TypeScript and Node.js every day.",
    skills: [] as string[],
    category: "engineering",
  } as any;
  const answers = (skills: string[]) => ({
    roles: ["Software Engineer"],
    resumeProfile: { jobTitles: ["Software Engineer"], skills, preferredRoles: [], yearsOfExperience: 3 },
  }) as any;

  it("React inside a labelled item counts as React", () => {
    const plain = scoreJobRecommendation(job, answers(["React"]), 0);
    const labelled = scoreJobRecommendation(job, answers(["Frameworks & Libraries: React"]), 0);
    expect(labelled.breakdown.skillsScore).toBe(plain.breakdown.skillsScore);
    expect(labelled.score).toBe(plain.score);
  });
});
