// The four context rules, each with a live row that produced a wrong skill before them. The text is the real
// description text, trimmed around the match - not invented examples - because a rule that only passes on invented
// examples is the failure this file exists to prevent.
import { describe, expect, it } from "vitest";
import { extractJobSkills, segmentDescription, SKILL_EXTRACTION_OPTIONS } from "@/lib/jobs/skillExtraction";

const OLD = { excludeCompanySections: false, dropHedges: false, dropEligibility: false, preferRequirements: false };

describe("company blurb is not evidence about the candidate", () => {
  it("does not read a sector out of the About us block", () => {
    const description = [
      "About us",
      "Vega is one of the fastest-growing startups in cybersecurity, redefining security analytics and operations with an AI-native platform.",
      "Requirements",
      "3+ years building backend services.",
    ].join("\n");
    const fixed = extractJobSkills({ title: "Software Engineer- Core", description });
    expect(fixed.skills).not.toContain("Security");
    const before = extractJobSkills({ title: "Software Engineer- Core", description }, OLD);
    expect(before.skills).toContain("Security");
    expect(fixed.excludedSectionChars).toBeGreaterThan(0);
  });

  it("segments a headed description and leaves unheaded text as other", () => {
    const sections = segmentDescription("Intro line.\nRequirements:\n- Python\nWhat you'll do\n- Build things");
    expect(sections.map((s) => s.kind)).toEqual(["other", "requirements", "responsibilities"]);
  });

  it("does not treat a sentence that begins with a heading word as a heading", () => {
    const sections = segmentDescription("Requirements for this role include a degree and five years of experience in the field.");
    expect(sections).toHaveLength(1);
    expect(sections[0].kind).toBe("other");
  });
});

describe("eligibility language is not a skill", () => {
  it("drops a security-clearance condition", () => {
    const description = [
      "Responsibilities",
      "Own the programme schedule and report status.",
      "Requirements",
      "Must be eligible to obtain a U.S. security clearance.",
      "Experience with Jira.",
    ].join("\n");
    const fixed = extractJobSkills({ title: "Technical Program Manager", description });
    expect(fixed.skills).not.toContain("Security");
    expect(fixed.eligibilityDropped).toBeGreaterThan(0);
    expect(extractJobSkills({ title: "Technical Program Manager", description }, OLD).skills).toContain("Security");
  });
});

describe("a hedge is not a requirement", () => {
  it("drops a nice-to-have", () => {
    const description = [
      "Requirements",
      "Experience with Tableau is a plus.",
      "Strong stakeholder management.",
    ].join("\n");
    const fixed = extractJobSkills({ title: "Engagement Manager", description });
    expect(fixed.skills).not.toContain("Tableau");
    expect(fixed.hedgeDropped).toBeGreaterThan(0);
    expect(extractJobSkills({ title: "Engagement Manager", description }, OLD).skills).toContain("Tableau");
  });

  it("keeps the same term when it is stated as required", () => {
    const description = "Requirements\nExpert Tableau and SQL required.";
    expect(extractJobSkills({ title: "Analyst", description }).skills).toContain("Tableau");
  });
});

describe("requirements outrank responsibilities when the cap binds", () => {
  it("keeps a requirements match over a responsibilities match at the cap", () => {
    const terms = ["Python", "Java", "Go", "Rust", "Kubernetes", "Terraform", "Docker", "AWS", "GCP", "Azure"];
    const description = [
      "Responsibilities",
      terms.map((t) => `You will work with ${t} systems.`).join(" "),
      "Requirements",
      "Deep React experience.",
    ].join("\n");
    const fixed = extractJobSkills({ title: "Engineer", description });
    expect(fixed.skills).toContain("React");
    const idx = fixed.skills.indexOf("React");
    const src = fixed.sources[idx];
    expect(src).toBe("requirements");
  });
});

describe("the options are switches, and all-off reproduces the old behaviour", () => {
  it("defaults every rule on", () => {
    expect(SKILL_EXTRACTION_OPTIONS).toEqual({
      excludeCompanySections: true, dropHedges: true, dropEligibility: true, preferRequirements: true,
    });
  });
  it("all-off keeps the company sector, the hedge and the clearance", () => {
    const description = ["About us", "A cybersecurity startup.", "Requirements", "Tableau is a plus.", "Security clearance required."].join("\n");
    const old = extractJobSkills({ title: "Analyst", description }, OLD);
    expect(old.skills).toContain("Security");
    expect(old.skills).toContain("Tableau");
    expect(old.excludedSectionChars).toBe(0);
  });
});
