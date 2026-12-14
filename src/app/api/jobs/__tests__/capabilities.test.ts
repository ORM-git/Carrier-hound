import { describe, expect, it } from "vitest";
import { computeAdvancedCapabilities } from "@/lib/preferences/advancedFilters";

const base = { enforced: true, hasServiceKey: true, preferredSkillsRankingFlag: "1" };
describe("advanced capabilities (server truth)", () => {
  it("excluded skills need the owner gate and the service key, and nothing else", () => {
    // Owner 14 Dec: the filter runs over rows the routes already fetched, so there is no RPC and no readiness flag to
    // wait for. The notice that used to say "saved, but not applied" is driven by this same boolean.
    expect(computeAdvancedCapabilities(base).excludedSkillsFilter).toBe(true);
    expect(computeAdvancedCapabilities({ ...base, enforced: false }).excludedSkillsFilter).toBe(false);
    expect(computeAdvancedCapabilities({ ...base, hasServiceKey: false }).excludedSkillsFilter).toBe(false);
  });
  it("preferred ranking is Pro-only by design and needs the gate, service key and its own flag", () => {
    expect(computeAdvancedCapabilities(base).preferredSkillsRanking).toBe(true);
    expect(computeAdvancedCapabilities({ ...base, preferredSkillsRankingFlag: undefined }).preferredSkillsRanking).toBe(false);
    expect(computeAdvancedCapabilities({ ...base, enforced: false }).preferredSkillsRanking).toBe(false);
    expect(computeAdvancedCapabilities({ ...base, hasServiceKey: false }).preferredSkillsRanking).toBe(false);
  });
});
