import { describe, expect, it } from "vitest";
import { computeAdvancedCapabilities, excludedSkillsKeysEnabled } from "@/lib/preferences/advancedFilters";

const base = { enforced: true, hasServiceKey: true, excludedSkillsRpcFlag: "1", preferredSkillsRankingFlag: "1" };
describe("advanced capabilities (server truth)", () => {
  it("excluded skills need the owner gate and the service key, and are OFF unless the variable is exactly 1", () => {
    expect(computeAdvancedCapabilities(base).excludedSkillsFilter).toBe(true);
    expect(computeAdvancedCapabilities({ ...base, enforced: false }).excludedSkillsFilter).toBe(false);
    expect(computeAdvancedCapabilities({ ...base, hasServiceKey: false }).excludedSkillsFilter).toBe(false);
    // 27 Dec 2026: unset is OFF again. For one day the sheet said "applied" about a filter that was live for every
    // reader with nobody having decided it, and the served build showed the cost (a guest lost 5 of 25 rows). The
    // sheet and the route both read excludedSkillsKeysEnabled, so they move together; this pins the direction.
    expect(computeAdvancedCapabilities({ ...base, excludedSkillsRpcFlag: undefined }).excludedSkillsFilter).toBe(false);
    expect(computeAdvancedCapabilities({ ...base, excludedSkillsRpcFlag: "true" }).excludedSkillsFilter).toBe(false);
    expect(computeAdvancedCapabilities({ ...base, excludedSkillsRpcFlag: "1" }).excludedSkillsFilter).toBe(true);
    expect(computeAdvancedCapabilities({ ...base, excludedSkillsRpcFlag: "0" }).excludedSkillsFilter).toBe(false);
    expect(computeAdvancedCapabilities({ ...base, excludedSkillsRpcFlag: "false" }).excludedSkillsFilter).toBe(false);
  });

  it("reads the exclusion the same way the route does, for every value of the one variable", () => {
    // The cell that fails if a second implementation reappears: the sheet's answer and the route's answer must agree
    // value for value, including the unset case.
    // Unrecognised values matter most: "yes" and "on" are OFF under strict_one, and that is exactly where a second
    // implementation that treated them as ON (a truthy check, a lower-cased list) would part company with the routes.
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
