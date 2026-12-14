import { describe, it, expect } from "vitest";
import {
  appendCompanyTypeParams,
  appendIndustryParams,
  companyTypeFilterRpcReady,
  computeAdvancedCapabilities,
  industryFilterRpcReady,
  normalizeCompanyTypes,
  parseCompanyTypeParams,
  parseIndustryParams,
  COMPANY_CATEGORY_IDS,
} from "../advancedFilters";
import { INDUSTRY_IDS } from "@/lib/companies/industryTaxonomy";
import { draftFromPreferences, validateDraft } from "../model";

// Two axes, two param pairs, one RPC. The industry axis carries the 24 sectors (companies.industry); the company
// type axis carries the four employer buckets (companies.category) that used to be printed under the word
// "Industry". These tests keep them from being confused again.

describe("industry params (the sector axis)", () => {
  it("round-trips valid ids and drops unknown client-side", () => {
    const p = new URLSearchParams();
    appendIndustryParams(p, ["cybersecurity", "bogus", "cybersecurity"], ["healthcare"]);
    const r = parseIndustryParams(p);
    expect(r).toEqual({ ok: true, include: ["cybersecurity"], exclude: ["healthcare"] });
  });

  it("absent = no filter, empty arrays = no-op", () => {
    expect(parseIndustryParams(new URLSearchParams())).toEqual({ ok: true, include: [], exclude: [] });
    expect(parseIndustryParams(new URLSearchParams({ industriesInclude: "[]" }))).toEqual({ ok: true, include: [], exclude: [] });
  });

  it("rejects malformed, unknown, duplicate and oversize server-side", () => {
    for (const raw of [
      "nope",
      "{}",
      '["X"]',
      '["healthcare","healthcare"]',
      "[1]",
      // A four-bucket company type is NOT a sector: the old ids must be rejected on this axis.
      '["MNC_BIGTECH"]',
      JSON.stringify([...INDUSTRY_IDS, "healthcare"]),
    ]) {
      expect(parseIndustryParams(new URLSearchParams({ industriesExclude: raw }))).toEqual({ ok: false });
    }
  });
});

describe("company type params (the four-bucket axis)", () => {
  it("round-trips valid ids and drops unknown client-side", () => {
    const p = new URLSearchParams();
    appendCompanyTypeParams(p, ["MNC_BIGTECH", "nope", "MNC_BIGTECH"], ["OTHER_STARTUPS"]);
    expect(parseCompanyTypeParams(p)).toEqual({ ok: true, include: ["MNC_BIGTECH"], exclude: ["OTHER_STARTUPS"] });
  });

  it("rejects a sector id on the company type axis", () => {
    expect(parseCompanyTypeParams(new URLSearchParams({ companyTypesInclude: '["healthcare"]' }))).toEqual({ ok: false });
    expect(parseCompanyTypeParams(new URLSearchParams({ companyTypesInclude: JSON.stringify([...COMPANY_CATEGORY_IDS, "MNC_BIGTECH"]) }))).toEqual({ ok: false });
  });

  it("normalizeCompanyTypes is safe on junk", () => {
    expect(normalizeCompanyTypes(undefined)).toEqual([]);
    expect(normalizeCompanyTypes(["HIGH_PRODUCT_YC", "x"])).toEqual(["HIGH_PRODUCT_YC"]);
  });
});

describe("readiness + capability", () => {
  const base = {
    enforced: true,
    hasServiceKey: true,
    excludedSkillsRpcFlag: undefined,
    preferredSkillsRankingFlag: undefined,
    industryQueryable: true,
  };

  it("only flag value 1 enables, and it needs the gate and service key", () => {
    expect(industryFilterRpcReady("1")).toBe(true);
    expect(industryFilterRpcReady("true")).toBe(false);
    expect(industryFilterRpcReady(undefined)).toBe(false);
    expect(companyTypeFilterRpcReady("1")).toBe(true);
    expect(companyTypeFilterRpcReady("0")).toBe(false);
    expect(computeAdvancedCapabilities({ ...base, industryFilterRpcFlag: undefined }).industryFilter).toBe(false);
    expect(computeAdvancedCapabilities({ ...base, companyTypeFilterRpcFlag: "1" }).companyTypeFilter).toBe(true);
    expect(computeAdvancedCapabilities({ ...base, hasServiceKey: false, companyTypeFilterRpcFlag: "1" }).companyTypeFilter).toBe(false);
  });

  it("a readiness flag without the migrated schema offers nothing, on either axis", () => {
    const caps = computeAdvancedCapabilities({
      ...base,
      industryQueryable: false,
      industryFilterRpcFlag: "1",
      companyTypeFilterRpcFlag: "1",
    });
    expect(caps.industryFilter).toBe(false);
    expect(caps.companyTypeFilter).toBe(false);
  });

  it("the two axes have separate flags", () => {
    const caps = computeAdvancedCapabilities({ ...base, industryFilterRpcFlag: "1", companyTypeFilterRpcFlag: undefined });
    expect(caps.industryFilter).toBe(true);
    expect(caps.companyTypeFilter).toBe(false);
  });
});

describe("preferences draft", () => {
  it("keeps the two axes apart and rejects a value in both lists of one axis", () => {
    const draft = draftFromPreferences({
      roles: [], categories: [], employmentTypes: [], locations: [], remotePreference: "any",
      dailyDigestOptIn: false, onboardingCompleted: false, updatedAt: "2026-12-14T00:00:00.000Z",
      preferredIndustries: ["healthcare", "bogus"],
      excludedIndustries: ["healthcare"],
      preferredCompanyTypes: ["MNC_BIGTECH"],
      excludedCompanyTypes: [],
    } as any);
    expect(draft.preferredIndustries).toEqual(["healthcare"]);
    expect(draft.preferredCompanyTypes).toEqual(["MNC_BIGTECH"]);
    const v = validateDraft(draft);
    expect(v.ok).toBe(false);
    expect(v.errors.industries).toBeTruthy();
    expect(v.errors.companyTypes).toBeUndefined();
  });
});
