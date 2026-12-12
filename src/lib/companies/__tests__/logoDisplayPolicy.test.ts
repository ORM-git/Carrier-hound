import { describe, expect, it } from "vitest";
import { hasEmployerLogoSource, welcomeRecommendedCount } from "../logoDisplayPolicy";

const jobs = [
  { id: "a", companyLogoUrl: "https://cdn.x/a.png" },
  { id: "b", logoUrl: "/logos/b.png" },
  { id: "c", companyDomain: "c.com" },
  { id: "d" },
  { id: "e", logoUrl: "  ", companyLogoUrl: null, companyDomain: " " },
  { id: "f", logoUrl: "javascript:x" },
];

describe("employer logo presence (#44 predicate, kept after the hide policy was removed)", () => {
  it("source predicate", () => {
    expect(jobs.map(hasEmployerLogoSource)).toEqual([true, true, true, false, false, false]);
  });

  it("the module no longer exports a filter: hiding on a missing logo is not available to callers", async () => {
    const mod: Record<string, unknown> = await import("../logoDisplayPolicy");
    expect(mod.applyLogoHidePolicy).toBeUndefined();
    expect(mod.isLogoHidden).toBeUndefined();
    expect(mod.shouldApplyLogoHidePolicy).toBeUndefined();
  });
});

describe("welcome count", () => {
  it("claims a number only when the total is a real matched total", () => {
    expect(welcomeRecommendedCount({ isDegraded: false, totalCount: 259, loaded: 10 })).toBe(30);
    expect(welcomeRecommendedCount({ isDegraded: false, totalCount: 4, loaded: 10 })).toBe(4);
  });

  it("claims nothing for a degraded answer, an unknown total, or an unfiltered estimate", () => {
    expect(welcomeRecommendedCount({ isDegraded: true, totalCount: 259, loaded: 10 })).toBeNull();
    expect(welcomeRecommendedCount({ isDegraded: false, totalCount: null, loaded: 10 })).toBeNull();
    expect(welcomeRecommendedCount({ isDegraded: false, totalCount: 259, loaded: 10, totalCountScope: "unfiltered_estimate" })).toBeNull();
  });
});
