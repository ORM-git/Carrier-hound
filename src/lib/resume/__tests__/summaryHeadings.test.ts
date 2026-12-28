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

describe("a heading that carries its text on the same line", () => {
  // Row 534 (28 Dec 2026): `Career Objective: I want to move into backend work` opened nothing. `isWhole` wants the whole
  // line to be the heading, so the line was captured nowhere, and the header block took it as the headline - the
  // reader's aspiration became the title and a generated sentence became the summary.
  //
  // The answer chosen here: a heading with text after the colon IS the heading, it opens its section, and the text after
  // the colon is that section's first line. The alternative - "not a heading at all" - would need a second rule to stop
  // it becoming the headline, and would still leave the reader's own sentence captured nowhere, so the aspiration would
  // simply be dropped instead of mis-filed.
  const parseLine = (line: string) =>
    parseResumeText(["RAVI KUMAR", "ravi@example.invalid", line, ...REST].join("\n")).profile;

  it("Career Objective: its text is the summary, and the line is not the headline", () => {
    const { headline, summary } = parseLine("Career Objective: I want to move into backend work.");
    expect(summary, "the aspiration was captured nowhere").toBe("I want to move into backend work.");
    expect(headline, "the aspiration became the headline").toBe("Software Engineer");
  });

  it("a summary heading with its text on the same line keeps the text and not the label", () => {
    const { headline, summary } = parseLine(`PROFESSIONAL SUMMARY: ${SENTENCE}`);
    expect(summary).toBe(SENTENCE);
    expect(summary, "the heading label was kept as summary text").not.toMatch(/professional summary/i);
    expect(headline).toBe("Software Engineer");
  });

  it("a labelled section heading stops the summary instead of adding to it", () => {
    const profile = parseResumeText(
      ["RAVI KUMAR", "ravi@example.invalid", "Professional Summary", SENTENCE, "SKILLS: Python, SQL", "EXPERIENCE", "Software Engineer, Acme Systems, 2022 - Present"].join("\n")
    ).profile;
    expect(profile.summary).toBe(SENTENCE);
    // The sentence itself mentions Python, so the skills line is identified by what it alone carries.
    expect(profile.summary, "a skills line was absorbed into the summary").not.toContain("SQL");
  });

  it("a labelled WORK EXPERIENCE line gives the role without the heading label", () => {
    // Found by composing rows 533 and 534 (28 Dec 2026). The summary stop was right - the page ended there - but the
    // same line was then read as a job line with the label still on it, so the card showed the role as
    // "WORK EXPERIENCE: Software Engineer" and that role became the headline. The label is the heading, not the role.
    const { headline, summary } = parseResumeText(
      ["RAVI KUMAR", "ravi@example.invalid", "Professional Summary", SENTENCE, "WORK EXPERIENCE: Software Engineer, Acme Systems, 2022 - Present", ...REST].join("\n")
    ).profile;
    expect(summary).toBe(SENTENCE);
    expect(headline, "the heading label is on the role").toBe("Software Engineer");
  });

  it("a heading whose text is only another section heading adds nothing to the summary", () => {
    // The other leak the composition surfaced: the text after the colon was appended whatever it said, so
    // "CAREER SUMMARY: WORK EXPERIENCE" made the summary the words "WORK EXPERIENCE".
    const { summary } = parseResumeText(
      ["RAVI KUMAR", "ravi@example.invalid", "CAREER SUMMARY: WORK EXPERIENCE", ...REST].join("\n")
    ).profile;
    expect(summary, "a section name was taken as the reader's own words").not.toBe("WORK EXPERIENCE");
  });

  it("a colon that is not a heading opens nothing", () => {
    // "Note: available from March" is a line of the summary, not a section: it must not end the summary and must not be
    // stripped of its label.
    const profile = parseResumeText(
      ["RAVI KUMAR", "ravi@example.invalid", "Professional Summary", SENTENCE, "Note: available from March.", ...REST].join("\n")
    ).profile;
    expect(profile.summary).toBe(`${SENTENCE} Note: available from March.`);
  });
});

describe("a resume headed WORK EXPERIENCE stops the summary there", () => {
  // Row 533 (28 Dec 2026): the heading stop that the summary reader uses names EXPERIENCE and WORK HISTORY but not WORK
  // EXPERIENCE or EMPLOYMENT HISTORY, and the SECTION_HEADING_ONLY clause that would catch them is gated on
  // `summaryDone`, which is only set inside the same branch - so the heading and every job line under it were absorbed
  // into the summary until the 350-character cap. The cells above miss it because their fixture says EXPERIENCE.
  const JOBS = ["Software Engineer, Acme Systems, 2022 - Present", "Built the billing service that handles 40k requests a day."];
  const parseHeaded = (heading: string) =>
    parseResumeText(["RAVI KUMAR", "ravi@example.invalid", "Professional Summary", SENTENCE, heading, ...JOBS, "SKILLS", "Python, SQL"].join("\n")).profile;

  it.each(["WORK EXPERIENCE", "WORK EXPERIENCE:", "Work Experience", "EMPLOYMENT HISTORY", "Employment History:", "employment history"])(
    "the jobs under %s are not in the summary",
    (heading) => {
      const { summary } = parseHeaded(heading);
      expect(summary, "a job line was absorbed into the summary").not.toContain("Acme Systems");
      expect(summary, "the heading itself was absorbed into the summary").not.toMatch(/work experience|employment history/i);
      expect(summary).toBe(SENTENCE);
    }
  );

  it("the reader still gets the jobs as experience, not only as lost summary text", () => {
    // The fix moves the heading out of the summary; it must not also stop the experience reader from seeing it.
    const profile = parseHeaded("WORK EXPERIENCE");
    expect(JSON.stringify(profile.experience ?? [])).toContain("Acme");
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
