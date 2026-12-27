import { describe, expect, it } from "vitest";
import { computeAdvancedCapabilities, excludedSkillsKeysEnabled } from "@/lib/preferences/advancedFilters";

const base = { enforced: true, hasServiceKey: true, excludedSkillsRpcFlag: "1", preferredSkillsRankingFlag: "1" };
describe("advanced capabilities (server truth)", () => {
  it("excluded skills need the owner gate and the service key, and are ON unless explicitly off", () => {
    expect(computeAdvancedCapabilities(base).excludedSkillsFilter).toBe(true);
    expect(computeAdvancedCapabilities({ ...base, enforced: false }).excludedSkillsFilter).toBe(false);
    expect(computeAdvancedCapabilities({ ...base, hasServiceKey: false }).excludedSkillsFilter).toBe(false);
    // 26 Dec 2026: unset is ON. The route applies the filter when the variable is unset, so a sheet that read the old
    // `=== "1"` rule said "not applied" about a filter that was applied.
    expect(computeAdvancedCapabilities({ ...base, excludedSkillsRpcFlag: undefined }).excludedSkillsFilter).toBe(true);
    expect(computeAdvancedCapabilities({ ...base, excludedSkillsRpcFlag: "true" }).excludedSkillsFilter).toBe(true);
    expect(computeAdvancedCapabilities({ ...base, excludedSkillsRpcFlag: "0" }).excludedSkillsFilter).toBe(false);
    expect(computeAdvancedCapabilities({ ...base, excludedSkillsRpcFlag: "false" }).excludedSkillsFilter).toBe(false);
  });

  it("reads the exclusion the same way the route does, for every value of the one variable", () => {
    // The cell that fails if a second implementation reappears: the sheet's answer and the route's answer must agree
    // value for value, including the unset case.
    // Unrecognised values matter most: "yes" and "on" are ON under off_by_explicit_false, and that is exactly where a
    // second implementation (a `=== "1"`, a truthy check, a lower-cased list) would survive the other cases.
    for (const value of [undefined, "", "1", "true", "yes", "on", "0", "false", "off", "no", "FALSE", " 0 "] as const) {
      const fromSheet = computeAdvancedCapabilities({ ...base, excludedSkillsRpcFlag: value }).excludedSkillsFilter;
      expect(fromSheet, String(value)).toBe(excludedSkillsKeysEnabled(value));
    }
  });
  it("preferred ranking is Pro-only by design and needs the gate, service key and its own flag", () => {
    expect(computeAdvancedCapabilities(base).preferredSkillsRanking).toBe(true);
    expect(computeAdvancedCapabilities({ ...base, preferredSkillsRankingFlag: undefined }).preferredSkillsRanking).toBe(false);
    expect(computeAdvancedCapabilities({ ...base, enforced: false }).preferredSkillsRanking).toBe(false);
    expect(computeAdvancedCapabilities({ ...base, hasServiceKey: false }).preferredSkillsRanking).toBe(false);
  });
});
