import { describe, expect, it } from "vitest";
import { extractJobSkills } from "../skillExtraction";

/**
 * Rules 2 and 3 of the same fix (13 Dec 2026), measured on the same 200-row labelled set as the tool-noun gate.
 *
 * Rule 2: a technical skill on a non-technical title. 6 of the 31 wrong instances in that set, and the class that
 * puts SAP on a CDL-A driver and Machine Learning on a business development rep.
 * Rule 3: a brand named in a sentence about the employer rather than the role - customer lists and partner
 * statements, which is how OpenAI and Figma reached an Account Executive's row.
 */
describe("rule 2: a technical skill on a non-technical title", () => {
  it("does not assign Machine Learning to a business development rep", () => {
    const out = extractJobSkills({
      title: "Business Development Representative",
      company: "Coframe",
      description: "You will prospect into mid-market accounts and run discovery calls. Our Machine Learning platform helps teams ship better copy.",
    });
    expect(out.skills).not.toContain("Machine Learning");
  });

  it("does not assign SAP to a truck driver", () => {
    const out = extractJobSkills({
      title: "CDL-A Local Driver",
      company: "Acme Freight",
      description: "Drive local routes, load and unload freight, and log hours. SAP experience is not required for this role.",
    });
    expect(out.skills).not.toContain("SAP");
  });

  it("does not assign Kubernetes to a recruiter", () => {
    const out = extractJobSkills({
      title: "Senior Talent Acquisition Partner",
      company: "Coralogix",
      description: "You will own full-cycle recruiting for engineering. Our teams run Kubernetes in production and you will learn the vocabulary.",
    });
    expect(out.skills).not.toContain("Kubernetes");
  });

  it("keeps a technical skill on a technical title", () => {
    const out = extractJobSkills({
      title: "Technical Sales Engineer",
      company: "Sand Tech",
      description: "You will demo our platform, run proof-of-concept deployments on AWS, and write Python scripts for customer integrations.",
    });
    expect(out.skills).toContain("AWS");
  });

  it("keeps SQL on a data analyst", () => {
    const out = extractJobSkills({
      title: "Data Analyst",
      company: "Acme",
      description: "Write SQL against our warehouse, build dashboards, and answer product questions with data.",
    });
    expect(out.skills).toContain("SQL");
  });

  it("keeps SQL and Python on a plain Program Manager", () => {
    // 26 Dec 2026: "program manager" left NON_TECHNICAL_TITLE for the reason "product manager" was never in it. A
    // programme manager is as likely to query a warehouse as a product manager is, and rule 2 exists for SAP on a
    // CDL-A driver, not for a title that plausibly uses the tool. A Technical Program Manager already escaped the list
    // through TECHNICAL_TITLE; the plain title should not be blocked where that one is not.
    const out = extractJobSkills({
      title: "Program Manager",
      company: "Acme",
      description: "You will write SQL against the delivery warehouse and maintain Python scripts that reconcile vendor feeds.",
    });
    expect(out.skills).toContain("SQL");
    expect(out.skills).toContain("Python");
  });

  it("still drops SQL from a recruiter, so the gate did not narrow with it", () => {
    const out = extractJobSkills({
      title: "Senior Talent Acquisition Partner",
      company: "Coralogix",
      description: "You will own full-cycle recruiting for engineering. Our teams write SQL against a warehouse you will never touch.",
    });
    expect(out.skills).not.toContain("SQL");
  });
});

describe("rule 3: a brand named in a sentence about the employer", () => {
  it("does not assign OpenAI or Figma from a customer list", () => {
    const out = extractJobSkills({
      title: "Account Executive",
      company: "Linear",
      description:
        "We are the platform of choice for more than 50,000 companies (including OpenAI, Figma and Ramp) to plan, build and ship their products. You will own a territory and close new business.",
    });
    expect(out.skills).not.toContain("OpenAI");
    expect(out.skills).not.toContain("Figma");
  });

  it("does not assign OpenAI from a partnership statement", () => {
    const out = extractJobSkills({
      title: "Business Development Representative",
      company: "Coframe",
      description: "We're the only marketing technology company officially partnered with OpenAI. You will book meetings with growth teams.",
    });
    expect(out.skills).not.toContain("OpenAI");
  });

  it("keeps OpenAI where the role uses it", () => {
    const out = extractJobSkills({
      title: "Research Engineer",
      company: "FAR.AI",
      description: "You will build evaluation harnesses and use the OpenAI API in experiments on white-box interpretability methods.",
    });
    expect(out.skills).toContain("OpenAI");
  });

  it("keeps a skill named in the requirements of a sales role", () => {
    const out = extractJobSkills({
      title: "Account Executive",
      company: "Acme",
      description: "Requirements: 3+ years closing mid-market SaaS. You will use Salesforce daily and report pipeline to the CRO.",
    });
    expect(out.skills).toContain("Salesforce");
  });
});
