import { describe, expect, it } from "vitest";
import { extractJobSkills } from "../skillExtraction";

/**
 * A tool is evidence of a tool, not of an occupation (13 Dec 2026).
 *
 * Fixtures are real rows from the 200-row labelled set over the 5,000-row backfill, where a tool noun landed on a
 * title outside its field: 18 of the 31 wrong skill instances in that set were this shape, and a wrongly assigned
 * skill makes the live skills filter exclude a job a reader should have seen.
 */
describe("a tool noun on a title outside its field", () => {
  it("does not assign Accounting to a Head of Legal", () => {
    const out = extractJobSkills({
      title: "Head of Legal",
      company: "Retool",
      description:
        "You will partner closely with our Accounting and Finance teams on revenue recognition and reporting. You will own commercial contracts, manage outside counsel, and maintain our entity records across jurisdictions.",
    });
    expect(out.skills).not.toContain("Accounting");
    expect(out.fieldRejected).toBeGreaterThan(0);
  });

  it("does not assign CRM to a Product Marketing Manager", () => {
    const out = extractJobSkills({
      title: "Senior Manager - Product Marketing",
      company: "Zenoti",
      description:
        "Own the go-to-market strategy for our platform. You will work with sales on enablement, keep our CRM records clean, and report pipeline influence to the leadership team each quarter.",
    });
    expect(out.skills).not.toContain("CRM");
  });

  it("does not assign Budgeting to a Product Marketing Manager", () => {
    const out = extractJobSkills({
      title: "Product Marketing Manager",
      company: "Abacum",
      description:
        "You will own positioning, messaging and launch content for the product. You will also handle budgeting for the launch events and track spend against plan.",
    });
    expect(out.skills).not.toContain("Budgeting");
  });

  it("does not assign Market Research to a recruiter", () => {
    const out = extractJobSkills({
      title: "Senior Recruiter, Public Sector GTM",
      company: "GitLab",
      description:
        "You will hire across our public sector go-to-market teams. You will conduct market research on compensation bands, build candidate pipelines, and partner with hiring managers on interview design.",
    });
    expect(out.skills).not.toContain("Market Research");
  });

  it("does not assign Salesforce to an AI architect", () => {
    const out = extractJobSkills({
      title: "Applied AI Architect-EMEA",
      company: "Talkdesk",
      description:
        "Design and ship LLM applications for enterprise customers in TypeScript and Python. You will integrate with the customer's Salesforce instance and expose the results over OAuth-secured APIs.",
    });
    expect(out.skills).not.toContain("Salesforce");
    expect(out.skills).toContain("Python");
  });
});

/**
 * An ambiguous acronym is resolved by the title's field or not assigned at all. These are worse than a boilerplate
 * leak: the stored value is not vague, it is confidently a different technology.
 */
describe("an acronym that means something else in this role's field", () => {
  const clinical =
    "You will ensure GCP compliance across all sponsored trials, lead GCP audits at investigator sites, and own the quality management system for clinical operations.";
  const materials =
    "Characterisation of packaging materials by SEM and EDS, plus mechanical testing of laminate structures and failure analysis of seal integrity.";

  it("does not store GCP as Google Cloud on a clinical quality director", () => {
    const out = extractJobSkills({ title: "Director, Clinical Quality Assurance", company: "Kailera Therapeutics", description: clinical });
    expect(out.skills).not.toContain("GCP");
  });

  it("does not store GCP as Google Cloud on a clinical research associate", () => {
    const out = extractJobSkills({ title: "Senior Clinical Research Associate", company: "Precisionmedicine", description: clinical });
    expect(out.skills).not.toContain("GCP");
  });

  it("does not store SEM as search engine marketing on a packaging engineer", () => {
    const out = extractJobSkills({ title: "Packaging Engineer - Materials", company: "Volantis Semiconductor", description: materials });
    expect(out.skills).not.toContain("SEM");
  });

  it("still stores GCP for a cloud engineer", () => {
    const out = extractJobSkills({
      title: "Senior Cloud Engineer",
      company: "Acme",
      description: "You will build services on GCP with Terraform and Kubernetes, and own our BigQuery data warehouse.",
    });
    expect(out.skills).toContain("GCP");
  });

  it("still stores SEM for a paid media manager", () => {
    const out = extractJobSkills({
      title: "Paid Media Manager",
      company: "Acme",
      description: "You will run SEM and paid social campaigns, manage bidding strategy, and report on search engine marketing performance.",
    });
    expect(out.skills).toContain("SEM");
  });
});

/** The gate must not cost recall where the title is in the tool's field. */
describe("a tool noun on a title inside its field is kept", () => {
  it("keeps CRM on an Account Executive", () => {
    const out = extractJobSkills({
      title: "Account Executive",
      company: "Moab",
      description: "You will manage a pipeline in our CRM, log every call in Salesforce, and forecast your quarter to the sales manager.",
    });
    expect(out.skills).toContain("CRM");
  });

  it("keeps Accounting on a Revenue Accounting Manager", () => {
    const out = extractJobSkills({
      title: "Revenue Accounting Manager",
      company: "CesiumAstro",
      description: "Own revenue accounting under ASC 606, run the monthly close, and partner with the auditors on technical accounting memos.",
    });
    expect(out.skills).toContain("Accounting");
  });

  it("keeps Market Research on a Product Marketing Manager", () => {
    const out = extractJobSkills({
      title: "Product Marketing Manager",
      company: "Acme",
      description: "You will run market research with win/loss interviews, size the segment, and turn the findings into positioning.",
    });
    expect(out.skills).toContain("Market Research");
  });

  it("keeps SEO and Google Ads on a growth marketing lead", () => {
    const out = extractJobSkills({
      title: "Growth Marketing Lead, Organic & Discovery",
      company: "Orchard",
      description: "Own SEO and Google Ads for the discovery surface, run technical audits, and grow organic signups quarter over quarter.",
    });
    expect(out.skills).toContain("SEO");
    expect(out.skills).toContain("Google Ads");
  });

  it("keeps Salesforce on a sales development representative", () => {
    const out = extractJobSkills({
      title: "Sales Development Representative",
      company: "Grafana Labs",
      description: "You will prospect into mid-market accounts, log activity in Salesforce, and book meetings for the account executives.",
    });
    expect(out.skills).toContain("Salesforce");
  });
});

/** A tool named in the title is in the role's field by definition; the gate is for body text only. */
describe("a tool named in the title is never gated", () => {
  it("keeps Google Ads on a Google Ads Manager", () => {
    expect(extractJobSkills({ title: "Google Ads Manager", description: "" }).skills).toContain("Google Ads");
  });

  it("keeps CRM on a CRM Manager", () => {
    expect(extractJobSkills({ title: "CRM Manager", description: "Own the platform roadmap." }).skills).toContain("CRM");
  });
});
