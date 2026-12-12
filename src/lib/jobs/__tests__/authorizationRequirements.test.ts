import { describe, expect, it } from "vitest";
import { extractAuthorizationRequirements as extract, contractVersion, type AuthorizationRequirements } from "../authorizationRequirements";

const unknownAll = (r: AuthorizationRequirements) => {
  expect([r.sponsorship.status, r.citizenship.status, r.clearance.status]).toEqual(["unknown", "unknown", "unknown"]);
  expect([r.sponsorship.statements, r.citizenship.statements, r.clearance.statements]).toEqual([[], [], []]);
};

describe("extractAuthorizationRequirements (offline, unwired)", () => {
  it("extracts explicit sponsorship offered, with the exact span", () => {
    const description = "About us. We offer H-1B visa sponsorship for this role.";
    const r = extract({ description });
    expect(r.contractVersion).toBe(contractVersion);
    expect(r.sponsorship.status).toBe("offered");
    const ev = r.sponsorship.statements[0].evidence;
    expect(ev).toMatchObject({ sourceField: "description", text: "We offer H-1B visa sponsorship for this role." });
    expect(description.slice(ev.span!.start, ev.span!.end)).toBe(ev.matched);
  });

  it("reads 'no sponsorship' as not_offered, never as required", () => {
    const r = extract({ description: "We are unable to sponsor visas; candidates must not require sponsorship now or in the future." });
    expect(r.sponsorship.status).toBe("not_offered");
    expect(r.sponsorship.statements.map((s) => [s.status, s.evidence.text])).toEqual([
      ["not_offered", "We are unable to sponsor visas"],
      ["not_offered", "candidates must not require sponsorship now or in the future."],
    ]);
  });

  it("keeps sponsorship unknown when the text only says the candidate must be authorized to work", () => {
    const r = extract({ description: "Candidates must be legally authorized to work in the United States." });
    expect(r.sponsorship).toMatchObject({ status: "unknown", reason: "work_authorization_only", statements: [] });
    expect(r.workAuthorizationStatements.map((e) => e.text)).toEqual(["Candidates must be legally authorized to work in the United States."]);
  });

  it("returns citizenship required with only the explicitly named country", () => {
    const r = extract({ description: "Applicants must be U.S. citizens due to contract requirements." });
    expect(r.citizenship).toMatchObject({ status: "required", countryScope: ["US"] });
    expect(r.citizenship.statements[0].evidence.text).toBe("Applicants must be U.S. citizens due to contract requirements.");
    // Citizen or permanent resident is not citizen-only: kept as unknown evidence.
    const pr = extract({ description: "Must be a US citizen or permanent resident." });
    expect(pr.citizenship).toMatchObject({ status: "unknown", reason: "citizenship_or_residency" });
    expect(pr.citizenship.vague.map((e) => e.text)).toEqual(["Must be a US citizen or permanent resident."]);
    expect(extract({ description: "Citizenship is not required for this role." }).citizenship.status).toBe("not_required");
  });

  it("returns clearance required with only the stated level", () => {
    const r = extract({ description: "Active TS/SCI clearance with polygraph is required." });
    expect(r.clearance).toMatchObject({ status: "required", levels: ["TS/SCI", "polygraph"] });
    const noLevel = extract({ description: "Must be able to obtain a security clearance." });
    expect(noLevel.clearance).toMatchObject({ status: "required", levels: [] });
  });

  it("returns clearance not_required only when the wording is about a job clearance", () => {
    expect(extract({ description: "No security clearance is required for this position." }).clearance.status).toBe("not_required");
    for (const description of ["Customs clearance is not required for these shipments.", "Medical clearance not needed.", "Huge clearance sale this week!"]) {
      expect(extract({ description }).clearance, description).toMatchObject({ status: "unknown", statements: [] });
    }
    // "do not hold ... must obtain" is a requirement, not a "no clearance" statement.
    expect(extract({ description: "Candidates who do not hold a Secret clearance must be able to obtain one." }).clearance).toMatchObject({ status: "required", levels: ["Secret"] });
  });

  it("returns conflicting sponsorship and keeps both spans", () => {
    const r = extract({ description: "We offer visa sponsorship for qualified candidates. Please note we cannot provide visa sponsorship for this position." });
    expect(r.sponsorship.status).toBe("conflicting");
    expect(r.sponsorship.statements.map((s) => s.status)).toEqual(["offered", "not_offered"]);
    expect(r.sponsorship.statements.every((s) => s.evidence.span !== null)).toBe(true);
  });

  it("keeps country-scoped statements scoped instead of making them global", () => {
    const single = extract({ description: "We are unable to sponsor visas for roles in the United States." });
    expect(single.sponsorship).toMatchObject({ status: "not_offered", countryScope: ["US"] });
    const split = extract({ description: "We can sponsor work visas for our United Kingdom roles, but we cannot sponsor visas in the US." });
    expect(split.sponsorship.status).toBe("varies_by_scope");
    expect(split.sponsorship.statements.map((s) => [s.status, s.countryScope])).toEqual([["offered", ["GB"]], ["not_offered", ["US"]]]);
  });

  it("ignores marketing uses of 'sponsor'", () => {
    unknownAll(extract({ description: "This is a sponsored listing. Our company sponsors local hackathons and is a corporate sponsor of PyCon." }));
  });

  it("returns unknown with a reason for missing or vague text", () => {
    for (const description of [null, "", "Great benefits and a friendly team."]) {
      const r = extract({ description });
      unknownAll(r);
      expect([r.sponsorship.reason, r.citizenship.reason, r.clearance.reason]).toEqual(["not_stated", "not_stated", "not_stated"]);
    }
    const vague = extract({ description: "Visa sponsorship may be discussed at a later stage." });
    expect(vague.sponsorship).toMatchObject({ status: "unknown", reason: "vague", statements: [] });
    expect(vague.sponsorship.vague.map((e) => e.text)).toEqual(["Visa sponsorship may be discussed at a later stage."]);
  });

  it("preserves source identity, row id, ATS field provenance and the contract version", () => {
    const r = extract({ source: "greenhouse", sourceRowId: "gh-123", description: "No security clearance required.", atsFields: { visa_sponsorship: false, citizenship_required: true } });
    expect(r.source).toEqual({ source: "greenhouse", sourceRowId: "gh-123" });
    expect(r.contractVersion).toBe("authorization-requirements-v1");
    expect(r.sponsorship.statements[0].evidence).toEqual({ sourceField: "ats.visa_sponsorship", text: "false", matched: "false", span: null });
    expect(r.citizenship).toMatchObject({ status: "required", countryScope: [] });
    expect(r.clearance.statements[0].evidence.sourceField).toBe("description");
    expect(extract({ description: null }).source).toBeNull();
  });

  it("negative control: employer, ATS host, country, industry, title, candidate preference or silence never create a result", () => {
    const silent = extract({
      employer: "Lockheed Martin",
      atsHost: "boards.greenhouse.io",
      country: "US",
      location: "Washington, DC",
      workModel: "onsite",
      industry: "Defense",
      title: "Cleared Software Engineer (TS/SCI)",
      candidateWorkAuth: "requires_sponsorship",
      description: "Join our mission-driven defense team in Washington, DC.",
    });
    unknownAll(silent);
    const positive = (r: AuthorizationRequirements) => [r.sponsorship.status, r.citizenship.status, r.clearance.status].some((s) => s !== "unknown");
    expect(positive(silent)).toBe(false);
    const ev = { sourceField: "description" as const, text: "", matched: "", span: null };
    expect(positive({ ...silent, sponsorship: { ...silent.sponsorship, status: "offered", statements: [{ status: "offered", countryScope: [], evidence: ev }] } })).toBe(true);
    expect(positive({ ...silent, clearance: { ...silent.clearance, status: "required", levels: ["TS/SCI"] } })).toBe(true);
  });
});
