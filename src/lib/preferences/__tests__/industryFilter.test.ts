import { describe, it, expect } from "vitest";
import {
  appendIndustryParams,
  computeAdvancedCapabilities,
  industryFilterRpcReady,
  normalizeIndustryList,
  parseIndustryParams,
  COMPANY_CATEGORY_IDS,
} from "../advancedFilters";
import { draftFromPreferences, validateDraft } from "../model";

describe("industry filter params", () => {
  it("round-trips valid ids and drops unknown client-side", () => {
    const p = new URLSearchParams();
    appendIndustryParams(p, ["MNC_BIGTECH", "bogus", "MNC_BIGTECH"], ["OTHER_STARTUPS"]);
    const r = parseIndustryParams(p);
    expect(r).toEqual({ ok: true, include: ["MNC_BIGTECH"], exclude: ["OTHER_STARTUPS"] });
  });
  it("absent = no filter, empty arrays = no-op", () => {
    expect(parseIndustryParams(new URLSearchParams())).toEqual({ ok: true, include: [], exclude: [] });
    expect(parseIndustryParams(new URLSearchParams({ industriesInclude: "[]" }))).toEqual({ ok: true, include: [], exclude: [] });
  });
  it("rejects malformed, unknown, duplicate and oversize server-side", () => {
    for (const raw of ["nope", "{}", '["X"]', '["MNC_BIGTECH","MNC_BIGTECH"]', "[1]", JSON.stringify([...COMPANY_CATEGORY_IDS, "MNC_BIGTECH"])]) {
      expect(parseIndustryParams(new URLSearchParams({ industriesExclude: raw }))).toEqual({ ok: false });
    }
  });
  it("normalizeIndustryList is safe on junk", () => {
    expect(normalizeIndustryList(undefined)).toEqual([]);
    expect(normalizeIndustryList(["HIGH_PRODUCT_YC", "x"])).toEqual(["HIGH_PRODUCT_YC"]);
  });
});

describe("industry readiness + capability", () => {
  it("only flag value 1 enables, and it needs the gate and service key", () => {
    expect(industryFilterRpcReady("1")).toBe(true);
    expect(industryFilterRpcReady("true")).toBe(false);
    expect(industryFilterRpcReady(undefined)).toBe(false);
    const base = { enforced: true, hasServiceKey: true, excludedSkillsRpcFlag: undefined, preferredSkillsRankingFlag: undefined };
    expect(computeAdvancedCapabilities({ ...base, industryFilterRpcFlag: undefined }).industryFilter).toBe(false);
    expect(computeAdvancedCapabilities({ ...base, industryFilterRpcFlag: "1" }).industryFilter).toBe(true);
    expect(computeAdvancedCapabilities({ ...base, industryFilterRpcFlag: "1", enforced: false }).industryFilter).toBe(false);
    expect(computeAdvancedCapabilities({ ...base, industryFilterRpcFlag: "1", hasServiceKey: false }).industryFilter).toBe(false);
  });
});

describe("industry model", () => {
  it("draft round-trips and blocks include+exclude overlap", () => {
    const d = draftFromPreferences({ preferredIndustries: ["MNC_BIGTECH"], excludedIndustries: ["MNC_BIGTECH"] } as any);
    expect(validateDraft(d).errors.industries).toBeTruthy();
    const ok = draftFromPreferences({ preferredIndustries: ["MNC_BIGTECH"], excludedIndustries: ["OTHER_STARTUPS"] } as any);
    expect(validateDraft(ok).errors.industries).toBeUndefined();
  });
});

describe("search route readiness (source contract)", () => {
  it("ignores saved industry params when not ready instead of returning 503", async () => {
    const fs = await import("fs");
    const src = fs.readFileSync("src/app/api/jobs/search/route.ts", "utf8");
    expect(src).toContain("const industryInclude = industryReady ? industryParse.include : [];");
    expect(src).not.toMatch(/industryActive && \(!hasServiceKey/);
  });
});
