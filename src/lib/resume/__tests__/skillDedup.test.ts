import { describe, expect, it } from "vitest";
import { parseResumeText } from "../parser";

/**
 * Owner report 9 Dec: "GitHub" appeared twice as a skill. A taxonomy entry that contains a shorter entry
 * ("GitHub Actions" contains "GitHub", "GitLab CI" contains "GitLab") matched both, so a resume that only
 * ever said "GitHub Actions" also claimed plain GitHub.
 */
const parse = (skillsLine: string) =>
  parseResumeText([
    "Ravi Kumar",
    "ravi@example.com",
    "Skills",
    skillsLine,
    "Experience",
    "Data Analyst, Acme Corp  Jan 2020 - Present",
  ].join("\n")).profile.skills;

describe("skill deduplication", () => {
  it("a compound skill does not also produce the shorter skill inside it", () => {
    expect(parse("GitHub Actions")).toEqual(["GitHub Actions"]);
  });

  it("the same holds for another compound entry", () => {
    expect(parse("GitLab CI")).toEqual(["GitLab CI"]);
  });

  it("a resume that really lists the shorter skill still gets it", () => {
    expect(parse("GitHub")).toEqual(["GitHub"]);
  });

  it("both listed means both kept", () => {
    const skills = parse("GitHub Actions, GitHub");
    expect(skills).toContain("GitHub Actions");
    expect(skills).toContain("GitHub");
  });

  it("other skills on the same line are untouched", () => {
    expect(parse("GitHub Actions, Docker, TypeScript").sort()).toEqual(["Docker", "GitHub Actions", "TypeScript"]);
  });
});
