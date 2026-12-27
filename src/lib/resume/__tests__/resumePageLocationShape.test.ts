// Row 34, 20 Dec: the Resume page parses an uploaded file with `parseResumeText`, not with the onboarding parser, and
// that path never had the place check added on 11 Dec. A resume with no location line in it was read as
// "Python, SQL" from its skills line - confirmed live on build 25f77c299, in the review panel, before any save.
// These cells pin the rule on both parsers and, more importantly, that they cannot drift apart again.
import { describe, expect, it } from "vitest";
import { parseResumeText } from "@/lib/resume/parser";
import { parseResumeProfileRules } from "@/lib/onboarding/resumeProfile";

const NOW = new Date("2026-12-20T00:00:00Z");

// The shape the verification lane uploaded: no place named anywhere in it.
const NO_PLACE = [
  "RAVI KUMAR",
  "ravi.kumar@example.invalid",
  "+91 98765 43210",
  "TECHNICAL SKILLS",
  "Python, SQL, AWS, Docker",
  "Frameworks & Libraries: React, FastAPI",
  "LANGUAGES",
  "English, Hindi, Marathi",
  "EXPERIENCE",
  "Software Engineer, Acme Systems, 2022 - Present",
  "EDUCATION",
  "B.Tech, Computer Science, 2021",
].join("\n");

const WITH_CITY = [
  "RAVI KUMAR",
  "ravi.kumar@example.invalid",
  "Bengaluru, Karnataka, India",
  "+91 98765 43210",
  "TECHNICAL SKILLS",
  "Python, SQL, AWS, Docker",
].join("\n");

function resumePageLocation(text: string): string | null {
  const parsed = parseResumeText(text);
  const fact = (parsed.facts || []).find((f: any) => f.id === "fact-location");
  return fact ? String(fact.value) : null;
}

describe("the resume page's parser applies the same place rule as the onboarding one", () => {
  it("does not read a skills line as the location", () => {
    expect(resumePageLocation(NO_PLACE)).toBeNull();
  });

  it("still reads a real city", () => {
    expect(resumePageLocation(WITH_CITY)).toBe("Bengaluru, Karnataka, India");
  });

  it("agrees with the onboarding parse on a resume that names no place", () => {
    const onboarding = parseResumeProfileRules(NO_PLACE, NOW).location;
    expect(onboarding).toBeNull();
    expect(resumePageLocation(NO_PLACE)).toBe(onboarding);
  });

  it("agrees with the onboarding parse on a resume that names one", () => {
    const onboarding = parseResumeProfileRules(WITH_CITY, NOW).location;
    expect(onboarding).toBe("Bengaluru, Karnataka, India");
    expect(resumePageLocation(WITH_CITY)).toBe(onboarding);
  });
});

// Row 212: one document, one stored location, whichever door read it.
describe("the resume page and onboarding store the same location", () => {
  const resume = (...header: string[]) =>
    ["RAVI KUMAR", "ravi.kumar@example.invalid", ...header, "+91 98765 43210", "EXPERIENCE", "Software Engineer, Acme Systems, 2022 - Present"].join("\n");
  const cases: Array<[string, string, string | null]> = [
    ["a skills line where a place would be", resume("SQL, MS Excel"), null],
    ["a city, a region and a country", resume("Bengaluru, Karnataka, India"), "Bengaluru, Karnataka, India"],
    ["no location line", resume(), null],
    ["a skills line above the real place", resume("SQL, MS Excel", "Pune, Maharashtra, India"), "Pune, Maharashtra, India"],
    ["a city alone on its line", resume("Mumbai"), "Mumbai"],
    ["a place inside the contact line", resume("ravi@x.invalid | Pune, Maharashtra"), "Pune, Maharashtra"],
    ["a labelled place", resume("Location: Chennai, Tamil Nadu"), "Chennai, Tamil Nadu"],
    ["a place in bold, in a markdown resume", resume("**Bengaluru, Karnataka, India**"), "Bengaluru, Karnataka, India"],
    ["a place in a markdown list", resume("- Pune, Maharashtra, India"), "Pune, Maharashtra, India"],
  ];
  it.each(cases)("%s", (_name, text, expected) => {
    expect(parseResumeProfileRules(text, NOW).location).toBe(expected);
    expect(parseResumeText(text).profile.location || null).toBe(expected);
  });
});
