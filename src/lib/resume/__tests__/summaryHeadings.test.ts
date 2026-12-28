// A reader's own summary was replaced by a generated sentence under five common headings, and "Career Objective" and
// "Professional Profile" became the headline (28 Dec 2026). The headline guard and the summary reader now share one list.
import { describe, expect, it } from "vitest";
import { parseResumeText } from "../parser";

const SENTENCE = "Backend engineer with four years building Python services.";
const REST = ["EXPERIENCE", "Software Engineer, Acme Systems, 2022 - Present", "SKILLS", "Python, SQL"];
const parse = (...top: string[]) => parseResumeText(["RAVI KUMAR", ...top, ...REST].join("\n")).profile;

const HEADINGS = [
  "Summary", "Professional Summary", "Career Summary", "Executive Summary", "Profile", "Profile Summary",
  "Professional Profile", "About", "About Me", "Objective", "Career Objective", "Personal Statement", "Introduction",
];

describe("a summary heading opens the summary and is never the headline", () => {
  it.each(HEADINGS)("the reader's sentence under %s is the summary", (heading) => {
    expect(parse("ravi@example.invalid", heading, SENTENCE).summary).toBe(SENTENCE);
  });

  it.each(HEADINGS)("%s is not the headline", (heading) => {
    expect(parse("ravi@example.invalid", heading, SENTENCE).headline).toBe("Software Engineer");
  });

  it.each(["Career Objective", "Professional Profile"])("%s is not the headline as the only line above the location", (heading) => {
    expect(parse(heading, "Pune, India").headline).toBe("Software Engineer");
  });

  it.each(["CAREER OBJECTIVE", "career objective", "Career Objective:", "EXECUTIVE SUMMARY :"])("%s is still a heading", (heading) => {
    const { headline, summary } = parse("ravi@example.invalid", heading, SENTENCE);
    expect({ headline, summary }).toEqual({ headline: "Software Engineer", summary: SENTENCE });
  });

  it("a real role above Professional Summary stays the headline", () => {
    const { headline, summary } = parse("Senior Backend Engineer", "ravi@example.invalid", "Professional Summary", SENTENCE);
    expect({ headline, summary }).toEqual({ headline: "Senior Backend Engineer", summary: SENTENCE });
  });

  it("a longer line that opens a summary still opens it", () => {
    expect(parse("ravi@example.invalid", "Summary of Qualifications", SENTENCE).summary).toBe(SENTENCE);
  });
});

describe("a resume with a summary heading and an objective heading", () => {
  const OBJECTIVE = "To lead a platform team that builds reliable tools for people who look for work.";
  const long = (text: string) => Array(6).fill(text);
  const summaryOf = (first: "Career Objective" | "Professional Summary", objective: string[], summary: string[]) => {
    const parts = [["Career Objective", ...objective], ["Professional Summary", ...summary]];
    return parse(...(first === "Career Objective" ? parts : parts.reverse()).flat());
  };

  it.each(["Career Objective", "Professional Summary"] as const)("keeps both sentences, the summary's first, when %s comes first", (first) => {
    expect(summaryOf(first, [OBJECTIVE], [SENTENCE])).toMatchObject({ headline: "Software Engineer", summary: `${SENTENCE} ${OBJECTIVE}` });
  });

  it.each(["Career Objective", "Professional Summary"] as const)("a summary over 350 characters does not cut the objective off when %s comes first", (first) => {
    const { summary } = summaryOf(first, [OBJECTIVE], long(SENTENCE));
    expect(summary.slice(0, -OBJECTIVE.length).length).toBeGreaterThan(350);
    expect(summary.slice(-OBJECTIVE.length)).toBe(OBJECTIVE);
  });

  it("a long Career Objective that comes first does not push out the Professional Summary", () => {
    expect(summaryOf("Career Objective", long(OBJECTIVE), [SENTENCE]).summary.slice(0, SENTENCE.length)).toBe(SENTENCE);
  });

  it("an objective after the last section is kept, and stops at the next heading", () => {
    const text = ["RAVI KUMAR", "Professional Summary", SENTENCE, ...REST, "Career Objective", OBJECTIVE, "LANGUAGES", "English, Hindi"];
    expect(parseResumeText(text.join("\n")).profile.summary).toBe(`${SENTENCE} ${OBJECTIVE}`);
  });

  it.each([["PROJECTS", "Objective"], ["SKILLS", "Objective-C, Swift"]])("under %s, the line %s adds nothing to the summary", (section, line) => {
    const text = ["RAVI KUMAR", "Executive Summary", SENTENCE, ...REST, section, line, "Cut the build time by half."];
    expect(parseResumeText(text.join("\n")).profile.summary).toBe(SENTENCE);
  });

  it("neither heading is the headline of that resume", () => {
    expect(summaryOf("Career Objective", long(OBJECTIVE), [SENTENCE]).headline).toBe("Software Engineer");
  });

  it.each(["Career Objective", "Objective"])("%s on its own still gives the summary", (heading) => {
    expect(parse(heading, OBJECTIVE).summary).toBe(OBJECTIVE);
  });

  it.each(["Summary reports prepared weekly", "About"])("the line %s inside a job does not go ahead of the objective", (line) => {
    const text = ["RAVI KUMAR", "Career Objective", OBJECTIVE, ...REST.slice(0, 2), line, "Handled 40 tickets a day.", ...REST.slice(2)];
    expect(parseResumeText(text.join("\n")).profile.summary).toBe(OBJECTIVE);
  });

  it("a summary heading with nothing under it leaves the objective", () => {
    expect(parse("Career Objective", OBJECTIVE, "Professional Summary").summary).toBe(OBJECTIVE);
  });
});
