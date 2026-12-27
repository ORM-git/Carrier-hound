// Row 184, 20 Dec 2026, on build 7e3f18b0c4: the review panel and /profile showed one sentence twice - under "Target
// Headline / Title" and again under "Professional Summary" - so the page looked like two people had filled it in.
//
// The cause is the header-block rule: the old headline loop skipped a section heading and took the line beneath it, so a
// resume whose summary sits under "PROFESSIONAL SUMMARY" had that sentence read as the headline as well as collected as
// the summary. The same fixture is row 213's, which is why one change covers both.
import { describe, expect, it } from "vitest";
import { parseResumeText } from "../parser";

const SUMMARY = "Backend engineer with four years building Python services and data pipelines.";

describe("a parsed summary lands in one field", () => {
  it("is not also read as the headline when it sits under its own heading", () => {
    const text = [
      "RAVI KUMAR",
      "ravi.kumar@example.invalid",
      "+91 98765 43210",
      "PROFESSIONAL SUMMARY",
      SUMMARY,
      "EXPERIENCE",
      "Software Engineer, Acme Systems, 2022 - Present",
      "TECHNICAL SKILLS",
      "Python, SQL",
    ].join("\n");
    const { profile } = parseResumeText(text);
    expect(profile.summary).toBe(SUMMARY);
    expect(profile.headline).not.toBe(SUMMARY);
    expect(profile.headline).not.toBe(profile.summary);
    // The headline is the role the resume states, which the reader recognises as their own.
    expect(profile.headline).toContain("Software Engineer");
  });

  it("keeps a real headline that sits above the summary heading", () => {
    const text = [
      "RAVI KUMAR",
      "ravi.kumar@example.invalid",
      "Senior Backend Engineer",
      "SUMMARY",
      SUMMARY,
      "EXPERIENCE",
      "Software Engineer, Acme Systems, 2022 - Present",
    ].join("\n");
    const { profile } = parseResumeText(text);
    expect(profile.headline).toBe("Senior Backend Engineer");
    expect(profile.summary).toBe(SUMMARY);
  });

  it("does not blank a headline that merely shares an opening word with the summary", () => {
    const text = [
      "RAVI KUMAR",
      "ravi.kumar@example.invalid",
      "Backend Engineer",
      "SUMMARY",
      SUMMARY,
      "EXPERIENCE",
      "Software Engineer, Acme Systems, 2022 - Present",
    ].join("\n");
    const { profile } = parseResumeText(text);
    expect(profile.headline).toBe("Backend Engineer");
  });
});
