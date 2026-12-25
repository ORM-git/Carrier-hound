import { describe, expect, it } from "vitest";
import { continuationPoolActive, hasExplicitFilterParams } from "../continuationGate";

const q = (s: string) => new URLSearchParams(s);
describe("continuation gate", () => {
  it("detects explicit filters, ignoring empty and all", () => {
    expect(hasExplicitFilterParams(q("country_code=IN&jobType=part-time"))).toBe(true);
    expect(hasExplicitFilterParams(q("remoteOnly=true"))).toBe(true);
    expect(hasExplicitFilterParams(q("page=1&pageSize=25&category=all&level="))).toBe(false);
    expect(hasExplicitFilterParams(q("experience=All Experience"))).toBe(false);
  });
  it("counts a job-function pick, a keyword and the other explicit params as filters (audit, 25 Dec)", () => {
    for (const k of ["jobFunctionCategory=Product", "jobFunctionSection=Product%20Management", "jobFunctionPill=Product%20Manager",
      "q=java", "search=java", "yearsBands=0-2", "companyTypesInclude=%5B%22startup%22%5D", "excludeTitle=intern",
      "includeCompany=Acme", "excludeCompany=Acme"]) {
      expect(hasExplicitFilterParams(q(k)), k).toBe(true);
    }
    expect(hasExplicitFilterParams(q("jobFunctionCategory=all&q="))).toBe(false);
    // The saved country travels as countryCode and only ranks, so it is not an explicit filter.
    expect(hasExplicitFilterParams(q("countryCode=IN"))).toBe(false);
  });
  const base = { flagOn: false, hasCachedIds: false, explicitFilters: true, matchedCount: 1, pageSize: 25 };
  it("builds the pool for an underfilled explicit-filter list without the flag", () => {
    expect(continuationPoolActive(base)).toBe(true);
  });
  it("does nothing without explicit filters, with a full page, or with cached ids", () => {
    expect(continuationPoolActive({ ...base, explicitFilters: false })).toBe(false);
    expect(continuationPoolActive({ ...base, matchedCount: 25 })).toBe(false);
    expect(continuationPoolActive({ ...base, hasCachedIds: true, flagOn: true })).toBe(false);
  });
  it("the flag keeps the old always-on rule", () => {
    expect(continuationPoolActive({ ...base, flagOn: true, explicitFilters: false, matchedCount: 40 })).toBe(true);
  });
});
