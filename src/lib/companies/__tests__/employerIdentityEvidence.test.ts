import { describe, expect, it } from "vitest";
import { contractVersion, employerIdentityEvidence as build, PRECEDENCE, type EmployerIdentityEvidence } from "../employerIdentityEvidence";

const msAlias = { alias: "Microsoft", employer: "Microsoft Corporation", canonicalDomain: "microsoft.com", evidence: "COMPANY_ALIASES['microsoft'] reviewed in #34 repair" };

describe("employerIdentityEvidence (offline, unwired)", () => {
  it("returns source_declared_agency from an explicit provider field, with provenance", () => {
    const r = build({ sourceDisplayName: "Acme Talent", providerFields: [{ field: "posted_by_agency", kind: "agency", value: true }] });
    expect(r.agency).toEqual({
      classification: "source_declared_agency",
      precedenceUsed: "provider_field",
      declarations: [{ value: "agency", level: "provider_field", field: "posted_by_agency", raw: true }],
    });
  });

  it("returns source_declared_employer from an explicit direct-employer field", () => {
    const r = build({ sourceDisplayName: "Globex", providerFields: [{ field: "is_direct_employer", kind: "direct_employer", value: true }] });
    expect(r.agency).toMatchObject({ classification: "source_declared_employer", precedenceUsed: "provider_field" });
    expect(r.agency.declarations[0]).toEqual({ value: "employer", level: "provider_field", field: "is_direct_employer", raw: true });
  });

  it("returns conflicting when provider and source metadata disagree, keeping both sides", () => {
    const r = build({
      providerFields: [{ field: "third_party", kind: "agency", value: true }],
      sourceMetadata: [{ field: "board.direct_employer", kind: "direct_employer", value: true }],
    });
    expect(r.agency.classification).toBe("conflicting");
    expect(r.agency.declarations.map((d) => [d.value, d.level, d.field])).toEqual([["agency", "provider_field", "third_party"], ["employer", "source_metadata", "board.direct_employer"]]);
    expect(r.conflicts).toContainEqual({ domain: "agency", values: ["agency", "employer"] });
  });

  it("maps a reviewed exact alias only for that exact name, keeping the reviewed evidence", () => {
    const r = build({ sourceDisplayName: "  MICROSOFT ", reviewedAliases: [msAlias] });
    expect(r.employer).toEqual({
      decision: "exact_alias",
      employer: "Microsoft Corporation",
      precedenceUsed: "reviewed_exact_alias",
      candidates: [{ employer: "Microsoft Corporation", level: "reviewed_exact_alias", evidence: [{ field: "sourceDisplayName", raw: "  MICROSOFT ", alias: "Microsoft", review: msAlias.evidence }] }],
    });
  });

  it("does not merge similar names, products, subsidiaries, regional names or legal entities without review", () => {
    for (const name of ["Microsoft India", "Microsoft Inc.", "Microsoft Azure", "Microsofton Bakery", "LinkedIn", "Google Cloud"]) {
      const r = build({ sourceDisplayName: name, reviewedAliases: [msAlias] });
      expect(r.employer, name).toMatchObject({ decision: "source_name", employer: name, precedenceUsed: "source_display_name" });
      expect(r.domain.candidates, name).toEqual([]);
    }
  });

  it("keeps staffing / consulting / services / agency names unknown for agency status", () => {
    for (const name of ["Acme Staffing", "Northwind Consulting", "Contoso IT Services", "The Brand Agency", "Kroll Bond Rating Agency"]) {
      const r = build({ sourceDisplayName: name });
      expect(r.agency, name).toEqual({ classification: "unknown", precedenceUsed: null, declarations: [] });
      expect(r.unknown, name).toContainEqual({ field: "agency", reason: "no_declaration" });
    }
  });

  it("never creates agency evidence from board tokens or ATS hosts", () => {
    const r = build({ sourceDisplayName: "Fabrikam", boardToken: "criminaljusticeagency", atsProvider: "greenhouse", applyUrlHost: "staffing-agency.example.com" });
    expect(r.agency.classification).toBe("unknown");
    expect(r.raw).toMatchObject({ boardToken: "criminaljusticeagency", atsProvider: "greenhouse", applyUrlHost: "staffing-agency.example.com" });
    expect(r.unusedInputs).toEqual(expect.arrayContaining(["boardToken", "atsProvider", "applyUrlHost"]));
  });

  it("keeps canonical domain evidence separate from display-name evidence", () => {
    const r = build({ sourceDisplayName: "Acme", canonicalDomain: "WWW.Globex.com" });
    expect(r.employer).toMatchObject({ decision: "source_name", employer: "Acme" });
    expect(r.domain).toEqual({ status: "stated", candidates: [{ domain: "globex.com", origin: "canonical_domain", raw: "WWW.Globex.com" }] });
    // A reviewed alias domain that disagrees with the source domain is a conflict, not a merge.
    const c = build({ sourceDisplayName: "Microsoft", canonicalDomain: "microsoft.co.in", reviewedAliases: [msAlias] });
    expect(c.domain.status).toBe("conflicting");
    expect(c.domain.candidates.map((d) => [d.domain, d.origin])).toEqual([["microsoft.co.in", "canonical_domain"], ["microsoft.com", "reviewed_alias"]]);
  });

  it("reports precedence and never skips an explicit higher-precedence record", () => {
    expect(PRECEDENCE).toEqual(["provider_field", "source_metadata", "reviewed_exact_alias", "source_display_name"]);
    const r = build({ sourceDisplayName: "Microsoft", reviewedAliases: [msAlias], providerFields: [{ field: "hiring_company", kind: "employer_name", value: "Globex Ltd" }] });
    expect(r.precedenceOrder).toEqual(PRECEDENCE);
    expect(r.employer.precedenceUsed).toBe("provider_field");
    expect(r.employer.decision).toBe("conflicting"); // the lower alias disagrees; both stay visible, none picked
    expect(r.employer.employer).toBeNull();
    expect(r.employer.candidates.map((c) => [c.employer, c.level])).toEqual([["Globex Ltd", "provider_field"], ["Microsoft Corporation", "reviewed_exact_alias"]]);
    // Agreement across levels is corroboration, not conflict.
    const agree = build({ sourceDisplayName: "Globex Ltd", sourceMetadata: [{ field: "company", kind: "employer_name", value: "globex ltd" }] });
    expect(agree.employer).toMatchObject({ decision: "source_name", employer: "globex ltd", precedenceUsed: "source_metadata" });
  });

  it("returns unknown, not a guessed employer, when name, domain and provider evidence are missing", () => {
    const r = build({ sourceDisplayName: "   ", canonicalDomain: null });
    expect(r.employer).toEqual({ decision: "unknown", employer: null, precedenceUsed: null, candidates: [] });
    expect(r.domain).toEqual({ status: "unknown", candidates: [] });
    expect(r.unknown).toEqual([{ field: "employer", reason: "no_name_evidence" }, { field: "agency", reason: "no_declaration" }, { field: "canonical_domain", reason: "not_supplied" }]);
    expect(build({ providerFields: [{ field: "agency", kind: "agency", value: "yes" }] }).unknown).toContainEqual({ field: "agency", reason: "non_boolean_declaration", evidence: { level: "provider_field", field: "agency", raw: "yes" } });
  });

  it("preserves source identity, source row id, raw values and contractVersion", () => {
    const r = build({ source: "greenhouse", sourceType: "ats", sourceRowId: "gh-9", sourceDisplayName: " Acme, Inc. ", canonicalDomain: "acme.com", boardToken: "acme" });
    expect(r.contractVersion).toBe("employer-identity-evidence-v1");
    expect(contractVersion).toBe("employer-identity-evidence-v1");
    expect(r.source).toEqual({ source: "greenhouse", sourceType: "ats", sourceRowId: "gh-9" });
    expect(r.raw).toEqual({ sourceDisplayName: " Acme, Inc. ", canonicalDomain: "acme.com", boardToken: "acme", atsProvider: null, applyUrlHost: null });
    expect(r.employer.candidates[0].evidence).toEqual([{ field: "sourceDisplayName", raw: " Acme, Inc. " }]);
    expect(build({}).source).toBeNull();
  });

  it("negative control: category, industry, apply URL, board token, word match or silence never flag an agency or merge an alias", () => {
    const flagged = (r: EmployerIdentityEvidence) => r.agency.classification !== "unknown" || r.employer.decision === "exact_alias";
    for (const input of [
      { sourceDisplayName: "Acme Staffing Agency", category: "INDIAN_IT_AND_OTHER", industry: "Staffing & Recruiting", applyUrlHost: "jobs.acme.com", boardToken: "acmestaffingagency" },
      { sourceDisplayName: "Microsoft Services", reviewedAliases: [msAlias], employerCategory: "MNC_BIGTECH" },
      {},
    ]) {
      const r = build(input);
      expect(flagged(r), JSON.stringify(input)).toBe(false);
      if (input.sourceDisplayName) expect(r.employer.employer).toBe(input.sourceDisplayName);
    }
    const silent = build({ sourceDisplayName: "Acme Staffing Agency", industry: "Staffing" });
    expect(silent.unusedInputs).toEqual(["industry"]);
    expect(() => expect(flagged({ ...silent, agency: { ...silent.agency, classification: "source_declared_agency" } })).toBe(false)).toThrow();
  });
});
