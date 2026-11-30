import { describe, expect, it } from "vitest";
import { extractTitleOccupation as extract, extractorVersion, type TitleOccupation } from "../titleOccupation";

describe("extractTitleOccupation (offline, unwired)", () => {
  it("normalizes case, whitespace and punctuation but keeps the raw title and seniority words", () => {
    const r = extract({ title: "  Sr.  Software   Engineer, Back-End (Remote) | C++/C# " });
    expect(r.extractorVersion).toBe(extractorVersion);
    expect(r.rawTitle).toBe("  Sr.  Software   Engineer, Back-End (Remote) | C++/C# ");
    expect(r.normalizedTitle).toBe("sr software engineer back-end remote c++ c#");
    expect(r.titleTokens).toEqual(["sr", "software", "engineer", "back-end", "remote", "c++", "c#"]);
    expect(extract({ title: "ＳＥＮＩＯＲ  .NET   Developer" }).normalizedTitle).toBe("senior .net developer");
  });

  it("gives one internal category candidate from an exact taxonomy slug or alias, with evidence", () => {
    expect(extract({ title: "Senior DevOps Engineer" }).internalCategoryCandidate).toEqual({ slug: "devops", matched: ["devops"], evidence: { sourceField: "title", raw: "Senior DevOps Engineer" } });
    // Multi-word aliases match as whole phrases; two aliases of one slug are still one candidate.
    expect(extract({ title: "Machine Learning Engineer (ML)" }).internalCategoryCandidate).toEqual({ slug: "ai-ml", matched: ["machine learning", "ml"], evidence: { sourceField: "title", raw: "Machine Learning Engineer (ML)" } });
    expect(extract({ title: "QA Analyst" }).internalCategoryCandidate?.slug).toBe("qa-testing");
  });

  it("keeps a title that matches several categories ambiguous", () => {
    const r = extract({ title: "Software Sales Executive" });
    expect(r.internalCategoryCandidate).toBeNull();
    expect(r.ambiguous).toEqual([
      { reason: "multiple_categories", candidates: [{ slug: "software", matched: ["software"] }, { slug: "sales", matched: ["sales"] }], evidence: { sourceField: "title", raw: "Software Sales Executive" } },
    ]);
  });

  it("returns unknown, with what was searched, when nothing matches safely", () => {
    const r = extract({ title: "Registered Nurse" });
    expect(r.normalizedTitle).toBe("registered nurse");
    expect([r.internalCategoryCandidate, r.sourceOccupationCodes, r.ambiguous, r.conflicts]).toEqual([null, [], [], []]);
    expect(r.unknown).toEqual([
      { field: "internal_category", searched: ["title"], evidence: { sourceField: "title", raw: "Registered Nurse" } },
      { field: "occupation_code", searched: ["sourceOccupationCodes", "title", "description"] },
    ]);
    // Whole tokens only: "developer" is a software alias, "developers" is not.
    expect(extract({ title: "Head of Developers Relations" }).internalCategoryCandidate).toBeNull();
    const empty = extract({ title: "   " });
    expect([empty.rawTitle, empty.normalizedTitle]).toEqual(["   ", null]);
    expect(empty.unknown.map((u) => u.field)).toEqual(["title", "internal_category", "occupation_code"]);
  });

  it("preserves an explicitly labeled source code as source evidence, never as validated", () => {
    const r = extract({ title: "Data Analyst", description: "About the role\nO*NET-SOC Code: 15-2051.00\nWe use SQL." });
    expect(r.sourceOccupationCodes).toEqual([
      { code: "15-2051.00", labeledSystem: "O*NET-SOC", validated: false, evidence: [{ sourceField: "description", raw: "O*NET-SOC Code: 15-2051.00", matched: "O*NET-SOC Code: 15-2051.00" }] },
    ]);
    const structured = extract({ title: "Nurse", sourceOccupationCodes: [{ code: "2221", system: "ISCO-08" }, "29-1141"] });
    expect(structured.sourceOccupationCodes.map((c) => [c.code, c.labeledSystem, c.validated, c.evidence[0].sourceField])).toEqual([
      ["2221", "ISCO-08", false, "sourceOccupationCodes"],
      ["29-1141", null, false, "sourceOccupationCodes"],
    ]);
    // The same code stated twice is one item with two pieces of evidence, not a conflict.
    const twice = extract({ title: "x", description: "SOC: 15-1252", sourceOccupationCodes: [{ code: "15-1252", system: "SOC" }] });
    expect([twice.sourceOccupationCodes.length, twice.sourceOccupationCodes[0].evidence.length, twice.conflicts]).toEqual([1, 2, []]);
  });

  it("keeps conflicting source codes in conflicts", () => {
    const r = extract({ title: "Engineer", description: "SOC code: 15-1252", sourceOccupationCodes: [{ code: "17-2141", system: "soc" }, { code: "2512", system: "ISCO-08" }] });
    expect(r.sourceOccupationCodes.map((c) => c.code)).toEqual(["17-2141", "2512", "15-1252"]);
    expect(r.conflicts).toEqual([{ domain: "occupation_code", labeledSystem: "soc", codes: ["17-2141", "15-1252"] }]); // ISCO is a different system, not a conflict
  });

  it("never turns employer industry or company category into an occupation code or category", () => {
    const r = extract({ title: "Accountant", industry: "Software", company_category: "MNC_BIGTECH", category: "engineering", country: "US", naics: "541511" });
    expect(r.sourceOccupationCodes).toEqual([]);
    expect(r.internalCategoryCandidate).toBeNull();
    expect(r.unknown.map((u) => u.field)).toEqual(["internal_category", "occupation_code"]);
    // An industry code labeled in text is not an occupation code either.
    expect(extract({ title: "Accountant", description: "NAICS: 541511\nIndustry code: 5415" }).sourceOccupationCodes).toEqual([]);
  });

  it("does not extract seniority or years: they stay words in the normalized title", () => {
    const r = extract({ title: "Senior Staff Engineer (10+ years)", description: "Requires 8 years of experience." });
    expect(r.normalizedTitle).toBe("senior staff engineer 10+ years");
    expect(Object.keys(r).sort()).toEqual(["ambiguous", "conflicts", "extractorVersion", "internalCategoryCandidate", "normalizedTitle", "rawTitle", "sourceOccupationCodes", "titleTokens", "unknown"]);
    expect(r.sourceOccupationCodes).toEqual([]);
  });

  it("negative control: an invented ISCO/SOC code, industry used as occupation, or a collapsed multi-match fails", () => {
    const noInventedCode = (r: TitleOccupation) => expect(r.sourceOccupationCodes).toEqual([]);
    const staysAmbiguous = (r: TitleOccupation) => {
      expect(r.internalCategoryCandidate).toBeNull();
      expect(r.ambiguous[0]?.candidates.map((c) => c.slug)).toEqual(["software", "sales"]);
    };
    const nurse = extract({ title: "Registered Nurse", industry: "Healthcare" });
    const mixed = extract({ title: "Software Sales Executive" });
    noInventedCode(nurse);
    staysAmbiguous(mixed);
    const fakeCode = (labeledSystem: string, raw: string) => ({ ...nurse, sourceOccupationCodes: [{ code: "2221", labeledSystem, validated: false as const, evidence: [{ sourceField: "title" as const, raw, matched: raw }] }] });
    expect(() => noInventedCode(fakeCode("ISCO-08", "Registered Nurse"))).toThrow();
    expect(() => noInventedCode(fakeCode("industry", "Healthcare"))).toThrow();
    expect(() => staysAmbiguous({ ...mixed, internalCategoryCandidate: { slug: "software", matched: ["software"], evidence: { sourceField: "title", raw: "Software Sales Executive" } }, ambiguous: [] })).toThrow();
  });
});
