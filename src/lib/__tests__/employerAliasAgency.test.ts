/** Fixture tests for scripts/analysis/employer-alias-agency.ts (row 34). Synthetic inputs + a sanity read of the committed table. */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildAliasTable, classifyAgency, parseCompanyAliases, resolveAlias, type NameClaim } from "../../../scripts/analysis/employer-alias-agency";

const PY = `X = 1
COMPANY_ALIASES: dict[str, tuple[str, str, str | None]] = {
    # token -> (canonical_name, category, canonical_domain)
    "tcs": ("Tata Consultancy Services", "INDIAN_IT_AND_OTHER", "tcs.com"),
    "microsoft": ("Microsoft", "MNC_BIGTECH", "microsoft.com"),
}
`;
const reviewed = parseCompanyAliases(PY, "enrichment.py");
const claim = (name: string, ats: string | null, token: string | null, source = "f.json[0]"): NameClaim => ({ name, ats, token, source });
const claims = [
  claim("Abnormal Security", "greenhouse", "abnormalsecurity", "reg[1]"),
  claim("Abnormal", "greenhouse", "abnormalsecurity", "cand[9]"),
  claim("Solo Co", "lever", "solo", "reg[2]"),
  claim("Microsoft Corporation", "workday", "microsoft", "seeds[3]"),
  claim("Microsoft", "workday", "microsoft", "reg[4]"),
];
const tokenOnly = [{ ats: "greenhouse", token: "map" }, { ats: "bamboohr", token: "map" }, { ats: "greenhouse", token: "mapbox" }];
const { aliasRows, unresolved } = buildAliasTable(reviewed, claims, tokenOnly);

describe("row 34 alias table", () => {
  it("parses the reviewed COMPANY_ALIASES block with line provenance", () => {
    expect(reviewed).toEqual([
      { token: "tcs", canonical: "Tata Consultancy Services", source: "enrichment.py:4" },
      { token: "microsoft", canonical: "Microsoft", source: "enrichment.py:5" },
    ]);
    expect(() => parseCompanyAliases("x = 1", "e.py")).toThrow(/not found/);
  });

  it("resolves reviewed and same-board aliases exactly", () => {
    expect(resolveAlias(aliasRows, "TCS")).toEqual({ employer: "Tata Consultancy Services", reason: "alias" });
    expect(resolveAlias(aliasRows, "abnormal")).toEqual({ employer: "Abnormal Security", reason: "alias" });
    expect(resolveAlias(aliasRows, "Microsoft Corporation")).toEqual({ employer: "Microsoft", reason: "alias" }); // reviewed name wins as canonical
    expect(aliasRows.find((r) => r.canonical === "Abnormal Security")!.aliases).toEqual([{ alias: "Abnormal", provenance: ["cand[9] (board greenhouse:abnormalsecurity)"] }]);
  });

  it("never resolves by prefix, substring or a single-name board", () => {
    expect(resolveAlias(aliasRows, "Microsoft India")).toEqual({ employer: null, reason: "no_alias_evidence" });
    expect(resolveAlias(aliasRows, "Abnormal Labs")).toEqual({ employer: null, reason: "no_alias_evidence" });
    expect(resolveAlias(aliasRows, "Solo Co")).toEqual({ employer: null, reason: "no_alias_evidence" });
  });

  it("the MAP case: a nameless token on two ATS stays unresolved and is never aliased", () => {
    expect(unresolved).toEqual({ map: ["bamboohr", "greenhouse"] });
    expect(resolveAlias(aliasRows, "MAP")).toEqual({ employer: null, reason: "no_alias_evidence" });
    expect(resolveAlias(aliasRows, "Mapbox")).toEqual({ employer: null, reason: "no_alias_evidence" });
  });
});

describe("row 34 agency classifier", () => {
  it.each([
    ["Acme Staffing Solutions", "staffing"], ["Northwind Recruitment Ltd", "recruitment"], ["Contoso Recruiters", "recruiters"],
    ["Fabrikam Executive Search", "executive_search"], ["Lakeside Employment Agency", "employment_agency"], ["Delta Recruiting Partners", "recruiting_firm"],
  ])("flags %s via %s", (name, rule) => {
    expect(classifyAgency(name)).toMatchObject({ flagged: true, rule });
  });

  it.each([
    ["Criminal Justice Agency", "no_explicit_agency_term"], ["The Brand Agency", "no_explicit_agency_term"],
    ["Infosys Consulting Services", "no_explicit_agency_term"], ["Talent Garden", "no_explicit_agency_term"],
    ["Acme Campus Recruiting", "no_explicit_agency_term"], ["SmartRecruiters", "control:ats_vendor"],
    ["criminaljusticeagency", "single_token_not_read"], ["randtstaffing", "single_token_not_read"],
  ])("does not flag %s (%s)", (name, reason) => {
    expect(classifyAgency(name)).toEqual({ flagged: false, rule: null, reason });
  });
});

describe("no fabricated defaults (mutation guards)", () => {
  it.each([undefined, null, "", "   ", 42, {}])("unstated name %p is not flagged and not resolved", (v) => {
    expect(classifyAgency(v)).toEqual({ flagged: false, rule: null, reason: "no_name_stated" });
    expect(resolveAlias(aliasRows, v)).toEqual({ employer: null, reason: "no_name_stated" });
  });

  it("an unknown name never echoes back as its own employer", () => {
    expect(resolveAlias(aliasRows, "Some New Startup").employer).toBeNull();
  });

  it("every flag carries a rule and every non-flag a reason", () => {
    for (const n of ["Acme Staffing", "Acme", "acme", "Acme Labs Inc", "The Agency"]) {
      const a = classifyAgency(n);
      expect(a.flagged ? a.rule : a.reason).toBeTruthy();
      if (!a.flagged) expect(a.rule).toBeNull();
    }
  });

  it("token-only boards and single-name boards create no alias rows", () => {
    expect(buildAliasTable([], [claim("Solo Co", "lever", "solo")], tokenOnly).aliasRows).toEqual([]);
  });
});

describe("committed table data/employer-alias-agency/v1.json", () => {
  const t = JSON.parse(fs.readFileSync(path.join(__dirname, "../../../data/employer-alias-agency/v1.json"), "utf8"));
  const files: string[] = t.sources.map((s: { file: string }) => s.file);
  it("is versioned and every row points at a listed repo source", () => {
    expect(t.version).toBe("employer-alias-agency-v1");
    for (const r of t.aliases) for (const p of [...r.canonicalProvenance, ...r.aliases.flatMap((a: { provenance: string[] }) => a.provenance)])
      expect(files.some((f) => p.startsWith(f))).toBe(true);
    for (const f of t.agency.flagged) expect(f.rule).toBeTruthy();
    expect(t.agency.tokensNotRead.every((tok: string) => !classifyAgency(tok).flagged)).toBe(true);
  });
});
