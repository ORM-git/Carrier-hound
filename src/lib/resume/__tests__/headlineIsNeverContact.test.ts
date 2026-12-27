// Row 213, 20 Dec 2026: the resume review panel's Headline came back as "+91 98765 43210" - the phone number, read as a
// job title - on the same fixture whose skills line was read as a location (row 212). The name loop already refused a
// line with a five-digit run; the headline loop refused only an email, a URL and a section heading, so the phone line
// under the email became the role. The onboarding parser has refused contact lines since 11 Dec; these cells put the
// same rule on the Resume page's parser, which is the one the review panel uses.
import { describe, expect, it } from "vitest";
import { parseResumeText } from "../parser";

const headlineOf = (text: string) => parseResumeText(text).profile.headline;

// The fixture the verification lane uploaded on build 25f77c299: name, email, phone, skills, one job, one degree, and
// no place anywhere. It is the same text row 212's cells use, so the two rows read one input.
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

describe("a resume's headline is never a contact line", () => {
  it("does not read the phone number as the role", () => {
    expect(headlineOf(NO_PLACE)).not.toBe("+91 98765 43210");
    expect(headlineOf(NO_PLACE)).not.toMatch(/\d{5,}/);
  });

  it.each([
    ["a bare phone", "98765 43210"],
    ["a labelled phone", "Contact: +91 98765 43210"],
    ["a North-American phone", "(555) 123-4567"],
    ["a mobile label", "Mobile 9876543210"],
    ["a LinkedIn line", "linkedin.com/in/ravikumar"],
  ])("refuses %s as the headline", (_label, line) => {
    const text = ["RAVI KUMAR", "ravi.kumar@example.invalid", line, "TECHNICAL SKILLS", "Python, SQL"].join("\n");
    expect(headlineOf(text)).not.toBe(line);
    expect(headlineOf(text)).not.toMatch(/\d{6,}/);
  });

  it("still reads a real role line as the headline", () => {
    const text = ["RAVI KUMAR", "ravi.kumar@example.invalid", "Senior Backend Engineer", "EXPERIENCE", "Software Engineer, Acme Systems, 2022 - Present"].join("\n");
    expect(headlineOf(text)).toBe("Senior Backend Engineer");
  });

  it("does not promote a body line to the headline once the header block has ended", () => {
    // With the phone refused, the line after it is a section heading, and the skills list below that is not a role.
    expect(headlineOf(NO_PLACE)).not.toBe("Python, SQL, AWS, Docker");
    expect(headlineOf(NO_PLACE)).not.toBe("TECHNICAL SKILLS");
    // It falls back to the role the resume states, which is a headline the reader can recognise.
    expect(headlineOf(NO_PLACE)).toContain("Software Engineer");
  });

  it("still reads a role line that carries a year, which is not a phone", () => {
    const text = ["RAVI KUMAR", "ravi.kumar@example.invalid", "Backend Engineer, 2022 - Present", "TECHNICAL SKILLS", "Python"].join("\n");
    expect(headlineOf(text)).toBe("Backend Engineer, 2022 - Present");
  });
});
