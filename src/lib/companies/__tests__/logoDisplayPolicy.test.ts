import { describe, expect, it } from "vitest";
import { applyLogoHidePolicy, hasEmployerLogoSource, sortUnresolvedLast } from "../logoDisplayPolicy";

const jobs = [
  { id: "a", companyLogoUrl: "https://cdn.x/a.png" },
  { id: "b", logoUrl: "/logos/b.png" },
  { id: "c", companyDomain: "c.com" },
  { id: "d" },
  { id: "e", logoUrl: "  ", companyLogoUrl: null, companyDomain: " " },
  { id: "f", logoUrl: "javascript:x" },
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
  it("Free/guest masked rows are untouched", () => {
    expect(applyLogoHidePolicy(jobs, { ...pro, isPro: false })).toHaveLength(6);
  });
  it("saved, liked, applied and hidden views are untouched", () => {
    for (const activeTab of ["saved", "liked", "applied"]) expect(applyLogoHidePolicy(jobs, { ...pro, activeTab })).toHaveLength(6);
    expect(applyLogoHidePolicy(jobs, { ...pro, viewingHidden: true })).toHaveLength(6);
  });
  it("a logo that failed to LOAD never removes the row", () => {
    // A load failure is a network fault, not a missing employer logo. Hiding on it withheld rows the server had
    // already returned: on a slow connection every image on page one times out, the list hits zero, and the page
    // fetches three more pages behind a loading label with nothing to show for them.
    const u = new Set(["a", "b", "c"]);
    expect(applyLogoHidePolicy(jobs, { ...pro, unresolvedIds: u }).map((j) => j.id)).toEqual(["a", "b", "c"]);
    // The no-source hide is unchanged, and the views the policy never applied to still are not thinned.
    expect(applyLogoHidePolicy(jobs, { ...pro, unresolvedIds: u, isPro: false })).toHaveLength(6);
    expect(applyLogoHidePolicy(jobs, { ...pro, unresolvedIds: u, activeTab: "saved" })).toHaveLength(6);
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

describe("a failed logo sorts to the bottom of a batch (#44, owner 11 Dec)", () => {
  const rows = [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }];
  it("resolved cards stay above unresolved ones, and nothing is removed", () => {
    expect(sortUnresolvedLast(rows, new Set(["b", "d"])).map((j) => j.id)).toEqual(["a", "c", "b", "d"]);
  });
  it("is stable inside each group", () => {
    expect(sortUnresolvedLast([{ id: "x" }, { id: "y" }, { id: "z" }], new Set(["x", "z"])).map((j) => j.id)).toEqual(["y", "x", "z"]);
  });
  it("leaves the list untouched when nothing failed to load", () => {
    expect(sortUnresolvedLast(rows, new Set())).toBe(rows);
    expect(sortUnresolvedLast(rows)).toBe(rows);
  });
});
