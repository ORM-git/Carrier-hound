import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { displayCountry } from "@/lib/countries";
import { hasServerApplicableFilter, isFilterChoiceActive, shouldUseServerPath } from "../serverPath";

const service = readFileSync("src/lib/jobs/service.ts", "utf8");
const page = readFileSync("src/app/jobs/page.tsx", "utf8");

describe("hasServerApplicableFilter", () => {
  it("forces the server path for every filter the route understands", () => {
    const cases = [
      { category: "logistics" },
      { countryCode: "IN" },
      { location: "Bengaluru" },
      { level: "senior" },
      { jobType: "full-time" },
      { workModel: "remote" },
      { remoteOnly: true },
      { experience: "3-5" },
      { datePosted: "7d" },
      { salaryMin: 1200000 },
      { sourceType: "direct" },
      { company: "Acme" },
      { search: "engineer" },
      { cursor: "abc" },
    ];
    for (const filters of cases) expect(hasServerApplicableFilter(filters), JSON.stringify(filters)).toBe(true);
  });

  it("reads the filter sheet's no-choice values as no filter", () => {
    expect(
      hasServerApplicableFilter({
        category: "all",
        countryCode: "all",
        location: "Any",
        level: "all",
        jobType: "all",
        workModel: "",
        experience: "all experience",
        datePosted: "Any time",
        salaryMin: "",
        sourceType: "all",
        company: "",
        search: "   ",
        cursor: null,
      })
    ).toBe(false);
  });
});

describe("shouldUseServerPath", () => {
  it("sends a filtered request to the server even when the account has a resume to match", () => {
    // The original bug: a Pro account with a resume took the direct query on a filtered URL.
    expect(
      shouldUseServerPath({ hasServerFilter: true, candidate: true, relevanceTerms: ["engineer", "analyst"] })
    ).toBe(true);
  });

  it("keeps the direct query only for an unfiltered match sort with a resume", () => {
    expect(shouldUseServerPath({ hasServerFilter: false, candidate: true, relevanceTerms: ["engineer"] })).toBe(false);
  });

  it("sends an unfiltered request to the server when there is no resume to match", () => {
    expect(shouldUseServerPath({ hasServerFilter: false, candidate: false, relevanceTerms: [] })).toBe(true);
  });

  it("sends an unfiltered request to the server when the resume yields no terms", () => {
    expect(shouldUseServerPath({ hasServerFilter: false, candidate: true, relevanceTerms: [] })).toBe(true);
  });

  it("sends a windowed request to the server", () => {
    expect(
      shouldUseServerPath({ hasServerFilter: false, candidate: true, relevanceTerms: ["x"], hasWindow: true })
    ).toBe(true);
  });

  it("is the rule the service calls, not a second copy of it", () => {
    expect(service).toMatch(/shouldUseServerPath\(\{ hasServerFilter, candidate: Boolean\(candidate\), relevanceTerms \}\)/);
    expect(service).not.toMatch(/hasServerFilter \|\| !candidate \|\| relevanceTerms\.length === 0/);
  });
});

describe("isFilterChoiceActive", () => {
  it("reads the sheet's no-choice values as no choice", () => {
    for (const v of ["all", "All", "any", "Any time", "all experience", "  ", "", null, undefined]) {
      expect(isFilterChoiceActive(v), String(v)).toBe(false);
    }
  });

  it("reads a real choice as a choice", () => {
    for (const v of ["logistics", "IN", "7d", "3-5", "senior"]) expect(isFilterChoiceActive(v), v).toBe(true);
  });

  it("is what the page counts its active filters with, so the two cannot drift", () => {
    expect(page).toMatch(/isFilterChoiceActive\(selectedDatePosted\)/);
    expect(page).toMatch(/isFilterChoiceActive\(selectedExperience\)/);
    expect(page).not.toMatch(/selectedDatePosted !== "Any time"/);
    expect(page).not.toMatch(/selectedExperience !== "All Experience"/);
  });
});

describe("the direct path carries the field the client filters on", () => {
  it("selects country, not only country_code", () => {
    const match = service.match(/const PUBLIC_SELECT_COLUMNS =\s*"([^"]+)"/);
    expect(match).not.toBeNull();
    const columns = (match as RegExpMatchArray)[1].split(",").map((c) => c.trim());
    expect(columns).toContain("country");
    expect(columns).toContain("country_code");
  });

  it("still resolves a country when only the code is stored", () => {
    expect(displayCountry("IN", undefined)).toBe("IN");
    expect(displayCountry(null, "India")).toBe("India");
    expect(displayCountry(null, undefined)).toBe("");
  });
});

describe("the empty-pool fallback", () => {
  it("never answers a browse category with the account's saved categories", () => {
    expect(service).toMatch(/browseCategoryActive/);
    expect(service).toMatch(/candidatePool\.length === 0 && !browseCategoryActive && preferences\?\.categories\?\.length/);
  });
});
