/**
 * The four classes the 117-row harvest left open after #3436, and the over-block that #3436's rule-3 extension caused.
 *
 * Every cell here is red before this change and green after it. The positive controls are not decoration: the 13 Dec
 * reversal of three blurb filters happened because a gate closed real skills, so the controls sit beside the failures
 * in the same file and are the reason a rule is allowed to stay.
 */
import { describe, expect, it } from "vitest";
import { extractJobSkills } from "../skillExtraction";

describe("class 1: React and Vue are context-required, not title-gated", () => {
  it("does not read 'react quickly to changes in trade' as React on a Product Manager", () => {
    const out = extractJobSkills({
      title: "Product Manager",
      company: "Acme",
      description: "You will react quickly to changes in trade and keep the roadmap moving for our retail customers.",
    });
    expect(out.skills).not.toContain("React");
  });

  it("does not read 'point de vue' as Vue on an Expansion Manager", () => {
    const out = extractJobSkills({
      title: "Expansion Manager",
      company: "Acme",
      description: "D'un point de vue commercial, vous piloterez l'ouverture de nouveaux marches.",
    });
    expect(out.skills).not.toContain("Vue");
  });

  it("keeps React when the title names it, whatever the sentence says", () => {
    const out = extractJobSkills({
      title: "React Developer",
      company: "Acme",
      description: "You will react quickly to changes in trade and keep the roadmap moving.",
    });
    expect(out.skills).toContain("React");
  });

  it("keeps Vue on a frontend title", () => {
    const out = extractJobSkills({
      title: "Frontend Engineer (Vue)",
      company: "Acme",
      description: "Build our design system and the pages that use it.",
    });
    expect(out.skills).toContain("Vue");
  });
});

describe("class 2: the employer's own name is not the role's skill", () => {
  it("does not assign Docker from 'About Docker' on a Docker posting", () => {
    const out = extractJobSkills({
      title: "Senior Backend Engineer",
      company: "Docker",
      description: "About Docker: we build the tools developers use every day. You will write Go services and own our API.",
    });
    expect(out.skills).not.toContain("Docker");
    expect(out.skills).toContain("Go");
  });

  it("does not assign a skill from a sentence naming the employer", () => {
    const out = extractJobSkills({
      title: "Customer Success Manager",
      company: "Eye Security",
      description: "Eye Security protects hundreds of companies across Europe. You will triage alerts and run incident response.",
    });
    // The title does not name Security, so the only evidence is the sentence about the employer.
    expect(out.skills).not.toContain("Security");
  });
});

describe("class 3: a client case-study paragraph is not a requirement", () => {
  it("does not assign AWS from 'Recent engagements: ... to AWS'", () => {
    const out = extractJobSkills({
      title: "Data Analytics Engineer",
      company: "Northwind Consulting",
      description:
        "Recent engagements: migrate a bank's warehouse to AWS. Add a Generative AI planner to a retailer's forecasting stack. You will write SQL and Python for our clients.",
    });
    expect(out.skills).not.toContain("AWS");
    expect(out.skills).toContain("SQL");
  });
});

describe("class 4: a partner-as-skill on an alliances title", () => {
  it("does not assign AWS to a Strategic Alliances Director", () => {
    const out = extractJobSkills({
      title: "Strategic Alliances Director",
      company: "Acme",
      description: "Own our AWS partnership, the joint roadmap and the co-sell motion with the partner's field team.",
    });
    expect(out.skills).not.toContain("AWS");
  });

  it("keeps AWS on a technical title that uses it", () => {
    const out = extractJobSkills({
      title: "Cloud Engineer",
      company: "Acme",
      description: "Deploy and operate our services on AWS, with Terraform and Kubernetes.",
    });
    expect(out.skills).toContain("AWS");
  });
});

describe("the over-block #3436 introduced, and the controls that must survive", () => {
  it("keeps AWS when 'our platform' sits in the role's own sentence", () => {
    // The cell that was red on #3436: "our platform" was treated as an employer cue, so the role's own work was
    // discarded. A product phrase is not a customer list.
    const out = extractJobSkills({
      title: "Technical Sales Engineer",
      company: "Sand Tech",
      description: "You will demo our platform, run proof-of-concept deployments on AWS, and write Python scripts for customer integrations.",
    });
    expect(out.skills).toContain("AWS");
    expect(out.skills).toContain("Python");
  });

  it("keeps Excel and Go from 'We need Excel and 5+ years of Go experience'", () => {
    const out = extractJobSkills({
      title: "Operations Analyst",
      company: "Acme",
      description: "We need Excel and 5+ years of Go experience for the reporting pipeline.",
    });
    expect(out.skills).toContain("Excel");
    expect(out.skills).toContain("Go");
  });

  it("keeps Python from a requirements bullet", () => {
    const out = extractJobSkills({
      title: "Backend Engineer",
      company: "Acme",
      description: "Requirements:\n- 5+ years of Python\n- Experience with PostgreSQL",
    });
    expect(out.skills).toContain("Python");
  });

  it("keeps OpenAI when the role uses it, because that sentence is the role's work", () => {
    const out = extractJobSkills({
      title: "Machine Learning Engineer",
      company: "Acme",
      description: "You will use the OpenAI API to build retrieval and evaluation pipelines.",
    });
    expect(out.skills).toContain("OpenAI");
  });
});
