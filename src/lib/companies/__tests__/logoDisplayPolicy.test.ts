import { describe, expect, it } from "vitest";
import { applyLogoHidePolicy, employerIsKnown, hasEmployerLogoSource, isLogoHidden, logoEvidence } from "../logoDisplayPolicy";

// Every row here names its employer: "this employer has no logo" is only an answer once the employer is known.
const jobs = [
  { id: "a", company: "Acme Ltd", companyLogoUrl: "https://cdn.x/a.png" },
  { id: "b", company: "Acme Ltd", logoUrl: "/logos/b.png" },
  { id: "c", company: "Acme Ltd", companyDomain: "c.com" },
  { id: "d", company: "Acme Ltd" },
  { id: "e", company: "Acme Ltd", logoUrl: "  ", companyLogoUrl: null, companyDomain: " " },
  { id: "f", company: "Acme Ltd", logoUrl: "javascript:x" },
];
const pro = { isPro: true, activeTab: "recommended", viewingHidden: false };

describe("logo hide policy (#44)", () => {
  it("source predicate", () => {
    expect(jobs.map(hasEmployerLogoSource)).toEqual([true, true, true, false, false, false]);
  });
  it("Pro feed hides jobs with no logo source, never mutates input", () => {
    const copy = [...jobs];
    expect(applyLogoHidePolicy(jobs, pro).map((j) => j.id)).toEqual(["a", "b", "c"]);
    expect(jobs).toEqual(copy);
  });
  it("a row whose employer was never fetched is unknown, not logo-less", () => {
    // The browser's own jobs_public pool: employer masked as the placeholder, no logo column in the select at all.
    const masked = [
      { id: "m1", company: "Verified Employer", logoUrl: null, companyLogoUrl: null, companyDomain: null },
      { id: "m2", company: "Verified Employer" },
      { id: "m3" },
      { id: "m4", company: "   " },
    ];
    expect(masked.map(logoEvidence)).toEqual(["unknown", "unknown", "unknown", "unknown"]);
    expect(masked.map(employerIsKnown)).toEqual([false, false, false, false]);
    expect(applyLogoHidePolicy(masked, pro).map((j) => j.id)).toEqual(["m1", "m2", "m3", "m4"]);
  });
  it("three answers, not two: present, absent, unknown", () => {
    expect(logoEvidence({ company: "Acme Ltd", companyLogoUrl: "https://cdn.x/a.png" })).toBe("present");
    expect(logoEvidence({ company: "Acme Ltd" })).toBe("absent");
    expect(logoEvidence({ company: "Verified Employer" })).toBe("unknown");
    // A logo URL that did arrive is still an answer, whatever the employer field says.
    expect(logoEvidence({ company: "Verified Employer", logoUrl: "/l.png" })).toBe("present");
  });
  it("a card that has already rendered is never taken away, even once its employer turns out to have no logo", () => {
    const shown = new Set(["d"]);
    expect(isLogoHidden(jobs[3], { ...pro, keepIds: shown })).toBe(false);
    expect(applyLogoHidePolicy(jobs, { ...pro, keepIds: shown }).map((j) => j.id)).toEqual(["a", "b", "c", "d"]);
    // An id the reader has not seen yet is still hidden, so the rule hides at composition and only at composition.
    expect(applyLogoHidePolicy(jobs, { ...pro, keepIds: new Set(["a"]) }).map((j) => j.id)).toEqual(["a", "b", "c"]);
  });
  it("Free/guest masked rows are untouched", () => {
    expect(applyLogoHidePolicy(jobs, { ...pro, isPro: false })).toHaveLength(6);
  });
  it("saved, liked, applied and hidden views are untouched", () => {
    for (const activeTab of ["saved", "liked", "applied"]) expect(applyLogoHidePolicy(jobs, { ...pro, activeTab })).toHaveLength(6);
    expect(applyLogoHidePolicy(jobs, { ...pro, viewingHidden: true })).toHaveLength(6);
  });
  it("jobs whose logo failed to load (unresolvedIds) are hidden on the Pro feed only", () => {
    const u = new Set(["a"]);
    expect(applyLogoHidePolicy(jobs, { ...pro, unresolvedIds: u }).map((j) => j.id)).toEqual(["b", "c"]);
    expect(applyLogoHidePolicy(jobs, { ...pro, isPro: false, unresolvedIds: u })).toHaveLength(6);
    expect(applyLogoHidePolicy(jobs, { ...pro, activeTab: "saved", unresolvedIds: u })).toHaveLength(6);
  });
  it("welcome count: no number is claimed once the policy has hidden anything", async () => {
    const { welcomeRecommendedCount } = await import("../logoDisplayPolicy");
    expect(welcomeRecommendedCount({ isDegraded: false, logoHidAny: false, totalCount: 584, loaded: 25 })).toBe(30);
    expect(welcomeRecommendedCount({ isDegraded: false, logoHidAny: false, totalCount: 0, loaded: 12 })).toBe(12);
    expect(welcomeRecommendedCount({ isDegraded: false, logoHidAny: true, totalCount: 584, loaded: 25 })).toBeNull();
    expect(welcomeRecommendedCount({ isDegraded: true, logoHidAny: false, totalCount: 584, loaded: 25 })).toBeNull();
  });
  it("welcome count: an unfiltered-estimate total is never shown and the loaded subset is not claimed as a total", async () => {
    const { welcomeRecommendedCount } = await import("../logoDisplayPolicy");
    expect(welcomeRecommendedCount({ isDegraded: false, logoHidAny: false, totalCount: 0, loaded: 25, totalCountScope: "unfiltered_estimate" })).toBeNull();
    expect(welcomeRecommendedCount({ isDegraded: false, logoHidAny: false, totalCount: 584, loaded: 25, totalCountScope: "unfiltered_estimate" })).toBeNull();
    expect(welcomeRecommendedCount({ isDegraded: false, logoHidAny: false, totalCount: 584, loaded: 25, totalCountScope: "matched" })).toBe(30);
  });
});
