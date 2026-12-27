import { describe, expect, it } from "vitest";
import { extractJobSkills, SKILL_MATCH_LIMIT, DESCRIPTION_SCAN_CHARS } from "../skillExtraction";

const skillsOf = (title: string, description = "") => extractJobSkills({ title, description }).skills;

describe("skill extraction: the substring traps that bit the ingest classifier (PR #1743 shapes)", () => {
  it("a pay rate in the title is not HR, and an HRIS title still is", () => {
    expect(skillsOf("Warehouse Associate - $55-$85/hr")).not.toContain("HRIS");
    expect(skillsOf("Warehouse Associate - $55-$85/hr")).toEqual([]);
    expect(skillsOf("HRIS Administrator")).toContain("HRIS");
  });

  it("Qatar is not QA, and Metadata is not data", () => {
    expect(skillsOf("Qatar Operations Manager")).toEqual([]);
    expect(skillsOf("Metadata Specialist")).not.toContain("Data Analysis");
    expect(skillsOf("Metadata Specialist")).not.toContain("Data Modeling");
    expect(skillsOf("Metadata Specialist")).toEqual([]);
  });

  it("Designated Hitter Coach is not design", () => {
    const s = skillsOf("Designated Hitter Coach");
    expect(s).not.toContain("Design Systems");
    expect(s).not.toContain("Responsive Design");
    expect(s).not.toContain("UI Design");
    expect(s).toEqual([]);
  });

  it("Google is not Go", () => {
    const s = skillsOf("Google Ads Manager");
    expect(s).not.toContain("Go");
    expect(s).not.toContain("Golang");
    // The real term in that title still matches.
    expect(s).toContain("Google Ads");
  });

  it("R&D, C-suite and iOS alone claim no single-letter or bare-symbol skill", () => {
    expect(skillsOf("R&D Scientist")).toEqual([]);
    expect(skillsOf("Executive Assistant to the C-suite")).toEqual([]);
    expect(skillsOf("iOS Developer")).not.toContain("Swift");
  });

  it("Excellent is not Excel", () => {
    expect(skillsOf("Customer Support Specialist", "Excellent communication and a great attitude.")).not.toContain("Excel");
    expect(skillsOf("Financial Analyst", "Advanced Excel models and pivot tables.")).toContain("Excel");
  });
});

describe("skill extraction: context guards on words that are also ordinary English", () => {
  it("Go needs a technical context, Golang does not", () => {
    expect(skillsOf("Engineer", "You will go to customer sites.")).not.toContain("Go");
    expect(skillsOf("Backend Engineer", "We write services in Go and deploy them daily.")).toContain("Go");
    expect(skillsOf("Backend Engineer", "Golang services.")).toContain("Golang");
  });

  it("Spark, Shell and Sketch need their technical context", () => {
    expect(skillsOf("Marketing Lead", "Spark new ideas and shell out rough sketches.")).not.toContain("Spark");
    expect(skillsOf("Data Engineer", "Build Apache Spark jobs.")).toContain("Spark");
    expect(skillsOf("Designer", "Sketch design files and prototypes.")).toContain("Sketch");
  });

  /**
   * The pair that DEFINES the ordinary-word rule (26 Dec 2026).
   *
   * A guard that closes "a shell company" by also closing "Shell scripting" is not a fix, it is a recall loss with a
   * green test. Both directions sit in one cell so neither can collapse silently: the technical sentence must yield
   * the skill and the ordinary one must not. Shell and Bash were in ORDINARY_WORD_SKILLS and failed the first half.
   */
  it("tells a shell script from a shell company, and a bash script from bashing something out", () => {
    expect(skillsOf("Ops", "Shell scripting for deployments.")).toContain("Shell");
    expect(skillsOf("Ops", "A shell company with no trading history.")).not.toContain("Shell");
    expect(skillsOf("Ops", "Bash scripting for the release pipeline.")).toContain("Bash");
    expect(skillsOf("Marketing Lead", "We will bash out a draft and refine it.")).not.toContain("Bash");
  });

  it("Security and Onboarding only count in their product sense", () => {
    expect(skillsOf("Facilities Assistant", "Site security badge duties.")).not.toContain("Security");
    expect(skillsOf("Security Engineer", "App security reviews and threat models.")).toContain("Security");
    expect(skillsOf("Customer Success Manager", "Own customer onboarding and renewals.")).toContain("Onboarding");
  });
});

describe("skill extraction: real listings and boundaries", () => {
  it("reads the canonical names out of a real backend listing", () => {
    const s = skillsOf(
      "Senior Backend Engineer",
      "We build with Node.js, TypeScript and PostgreSQL on AWS, ship with Docker and Kubernetes, and deploy through GitHub Actions."
    );
    expect(s).toEqual(expect.arrayContaining(["Node.js", "TypeScript", "PostgreSQL", "AWS", "Docker", "Kubernetes", "GitHub Actions"]));
  });

  it("does not match a term inside a longer product name", () => {
    expect(skillsOf("Frontend Engineer", "Experience with Node.jsx tooling.")).not.toContain("Node.js");
  });

  it("is case-insensitive and deduped", () => {
    const s = skillsOf("DATA ANALYST", "python. PYTHON. Python.");
    expect(s).toContain("Python");
    expect(s.filter((x) => x === "Python")).toHaveLength(1);
  });

  it("caps the list and scans a bounded slice of the description", () => {
    const long = SKILLS_TAXONOMY_SAMPLE.repeat(3);
    const r = extractJobSkills({ title: "Everything Engineer", description: long });
    expect(r.skills.length).toBeLessThanOrEqual(SKILL_MATCH_LIMIT);
    const huge = "x".repeat(DESCRIPTION_SCAN_CHARS + 5000) + " Python";
    expect(extractJobSkills({ title: "", description: huge }).descriptionChars).toBe(DESCRIPTION_SCAN_CHARS);
    expect(extractJobSkills({ title: "", description: huge }).skills).toEqual([]);
  });

  it("returns nothing for empty input and reports the description length it saw", () => {
    expect(extractJobSkills({ title: null, description: null })).toEqual({
      skills: [],
      fromTitle: false,
      contextRejected: 0,
      fieldRejected: 0,
      technicalTitleRejected: 0,
      companyMentionRejected: 0,
      descriptionChars: 0,
      // The counter this branch exists for: nothing was read, so nothing was skipped. A 0 here has to mean "no
      // description", which is why descriptionChars stays the available length on the title-only path.
      skippedDescriptionChars: 0,
    });
    expect(extractJobSkills({ title: "Analyst", description: "Python" }).descriptionChars).toBe(6);
  });

  it("marks a title hit as stronger evidence than a description hit", () => {
    expect(extractJobSkills({ title: "React Developer", description: "" }).fromTitle).toBe(true);
    expect(extractJobSkills({ title: "Developer", description: "We use React." }).fromTitle).toBe(false);
  });
});

/** Enough distinct terms to exercise the cap. */
const SKILLS_TAXONOMY_SAMPLE =
  "JavaScript TypeScript Python Java C++ C# Rust PHP Ruby Kotlin SQL HTML CSS React Angular Svelte Redux GraphQL Django Flask Laravel MySQL MongoDB Redis PostgreSQL Docker Kubernetes Terraform Linux Nginx Ansible Figma Photoshop Illustrator Excel QuickBooks Salesforce Jira Agile Scrum Jest Cypress Playwright Selenium Git";
