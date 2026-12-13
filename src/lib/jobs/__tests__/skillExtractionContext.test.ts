// The four context rules, each with a live row that produced a wrong skill before them. The text is the real
// description text, trimmed around the match - not invented examples - because a rule that only passes on invented
// examples is the failure this file exists to prevent.
import { describe, expect, it } from "vitest";
import { extractJobSkills, segmentDescription, stripMarkup, SKILL_EXTRACTION_OPTIONS } from "@/lib/jobs/skillExtraction";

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

describe("a hedge keeps the term, because the field feeds an exclusion filter", () => {
  it("keeps a nice-to-have by default", () => {
    // Reversed on 13 Dec: dropping the term made the exclusion filter under-exclude, which the reader experiences as
    // "the filter does not work". A job that offers Python as a plus is still a job a Python-excluder does not want.
    const description = ["Requirements", "Experience with Tableau is a plus.", "Strong stakeholder management."].join("\n");
    const fixed = extractJobSkills({ title: "Engagement Manager", description });
    expect(fixed.skills).toContain("Tableau");
    expect(SKILL_EXTRACTION_OPTIONS.dropHedges).toBe(false);
  });

  it("still drops the sentence when the switch is on, for measurement", () => {
    const description = ["Requirements", "Experience with Tableau is a plus."].join("\n");
    const dropped = extractJobSkills({ title: "Engagement Manager", description }, { dropHedges: true });
    expect(dropped.skills).not.toContain("Tableau");
    expect(dropped.hedgeDropped).toBeGreaterThan(0);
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
  it("defaults every rule on, and the title-only mode off", () => {
    // titleOnly is a mode, not a rule: the four switches below are the context rules, and titleOnly must default off
    // because a default of on would starve every caller that forgot to pass options, the backfill included.
    expect(SKILL_EXTRACTION_OPTIONS).toEqual({
      titleOnly: false, excludeCompanySections: true, dropHedges: false, dropEligibility: true, preferRequirements: true,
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

describe("markup is not text", () => {
  it("does not read a CSS class or an html binding as a skill", () => {
    const description = '<div class="fabric-5qovnk-root MuiBox-root css-9jay18" data-bind="html: pageData()"><p>Real Estate</p></div>';
    const r = extractJobSkills({ title: "Real Estate Acquisition Consultant", description });
    expect(r.skills).not.toContain("CSS");
    expect(r.skills).not.toContain("HTML");
  });

  it("keeps the words the tags wrapped", () => {
    expect(stripMarkup("<p>Python &amp; SQL</p>")).toContain("Python");
    expect(stripMarkup("<p>Python &amp; SQL</p>")).toContain("SQL");
  });
});

describe("a negation is not evidence", () => {
  it("rejects a term the sentence says is absent", () => {
    const description = "We do not employ machine learning technologies during this phase.";
    const r = extractJobSkills({ title: "Middle Project Manager", description });
    expect(r.skills).not.toContain("Machine Learning");
    expect(r.negated).toBeGreaterThan(0);
  });

  it("keeps the same term when the sentence affirms it", () => {
    const r = extractJobSkills({ title: "ML Engineer", description: "You will build machine learning models." });
    expect(r.skills).toContain("Machine Learning");
  });
});

describe("the employer's own name is not a skill", () => {
  it("rejects a term that is the company", () => {
    const description = "Figma is growing our team of passionate creatives and builders on a mission.";
    const r = extractJobSkills({ title: "Account Executive", description, company: "Figma" });
    expect(r.skills).not.toContain("Figma");
    expect(r.selfNamed).toBeGreaterThan(0);
  });
});

describe("boilerplate and funding sentences describe the company, not the job", () => {
  it("drops a recruiter boilerplate sentence", () => {
    const description = ["Responsibilities", "Support families in crisis.", "Our recruiting team will review your application."].join("\n");
    const r = extractJobSkills({ title: "Social Worker", description });
    expect(r.skills).not.toContain("Recruiting");
  });

  it("drops a funding sentence", () => {
    const description = ["Requirements", "Five years of nursing experience.", "We raised a $250M Series E at a $2.3B valuation."].join("\n");
    const r = extractJobSkills({ title: "Nurse", description });
    expect(r.skills).not.toContain("Valuation");
  });
});

describe("a customer list names other companies, not the candidate's skills", () => {
  it("does not read a company out of an industry-leaders sentence", () => {
    const description = [
      "About Pigment",
      "Industry leaders like Unilever, Uber, Anthropic, Snowflake, and Siemens use Pigment every day.",
      "Requirements",
      "Five years of enterprise sales experience.",
    ].join("\n");
    const r = extractJobSkills({ title: "People Operations Partner", description, company: "Pigment" });
    expect(r.skills).not.toContain("Snowflake");
  });

  it("drops a trusted-by sentence with no heading to exclude", () => {
    const r = extractJobSkills({
      title: "Account Executive",
      description: "Trusted by GitLab, Notion and Figma to run their revenue operations. We are hiring a seller.",
      company: "Acme",
    });
    expect(r.skills).not.toContain("GitLab");
  });
});

describe("agency boilerplate in the plural", () => {
  it("drops 'are currently recruiting' as well as 'is recruiting'", () => {
    const r = extractJobSkills({
      title: "Band 7 Cath Lab Radiographer",
      description: "The Radiography team at Pulse are currently recruiting for a Band 7 Cath Lab Radiographer.",
      company: "Pulse Healthcare",
    });
    expect(r.skills).not.toContain("Recruiting");
  });
});

// Found by measuring recall on 150 fresh rows (13 Dec 2026): the section classifier was the single largest cause of
// a posting producing nothing. Two failure modes, both from real rows: "About the role" and "About you" matched the
// company heading, and a company heading with nothing after it in the heading list swallowed the whole posting.
// The three texts below are those rows, trimmed around the match.
describe("a heading is only a company heading when it is about the company", () => {
  it("does not read 'About the Role at <employer>' as a company blurb", () => {
    const description = [
      "About the Role at RobCo",
      "In this key role, you act as a primary driver for our revenue growth in the US market.",
      "Pipeline Hygiene & Data Quality: Maintain rigorous CRM hygiene in Hubspot, ensuring accurate pipeline tracking.",
    ].join("\n");
    const fixed = extractJobSkills({ title: "Account Executive (US)", description });
    expect(fixed.skills).toContain("HubSpot");
  });

  it("reads 'About you' as the candidate's requirements, not as the company", () => {
    const description = [
      "About us",
      "We are a fast-growing cybersecurity startup redefining security analytics.",
      "About you",
      "You are proficient in Python and PostgreSQL, and you have shipped production services.",
    ].join("\n");
    const fixed = extractJobSkills({ title: "Backend Engineer", description });
    expect(fixed.skills).toContain("Python");
    expect(fixed.skills).not.toContain("Security");
  });

  it("does not exclude every section of a posting whose only heading is a company heading", () => {
    const description = [
      "About Bright Vision Technologies",
      "Bright Vision Technologies is a technology consulting and software development company.",
      "Job Title: Senior Cybersecurity Analyst",
      "Requirements: Expert knowledge of Windows, macOS, Linux/Unix, and IBM i.",
    ].join("\n");
    const fixed = extractJobSkills({ title: "Senior Cybersecurity Analyst", description });
    expect(fixed.skills).toContain("Linux");
  });

  it("still excludes a company block when there is other text to read", () => {
    const description = [
      "About us",
      "We are a fast-growing cybersecurity startup.",
      "What you'll do",
      "Build the ingestion pipeline.",
    ].join("\n");
    const fixed = extractJobSkills({ title: "Data Engineer", description });
    expect(fixed.skills).not.toContain("Security");
    expect(fixed.excludedSectionChars).toBeGreaterThan(0);
  });
});
