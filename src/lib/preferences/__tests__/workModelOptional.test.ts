import { describe, it, expect } from "vitest";
import { validateDraft, type PreferencesDraft } from "../model";

// Owner decision, 10 Dec: an empty work model means "no work-model filter", exactly like an empty job type, so it
// must not block the save and the sheet must not ask for one. Blocking stopped a reader who only wanted to set a
// salary, and the ones who pushed through ticked something arbitrary, which is worse for the filter data.
function draft(over: Partial<PreferencesDraft> = {}): PreferencesDraft {
  return {
    roles: ["Engineering"],
    excludedTitles: [],
    workModels: [],
    preferredSkills: [],
    excludedSkills: [],
    preferredIndustries: [],
    excludedIndustries: [],
    includedCompanies: [],
    excludedCompanies: [],
    minSalary: null,
    salaryCurrency: null,
    requiredYearsMin: null,
    requiredYearsMax: null,
    excludeClearance: false,
    excludeCitizenOnly: false,
    roleTrack: null,
    excludeStaffingAgencies: false,
    ...over,
  } as PreferencesDraft;
}

describe("validateDraft: work model is optional", () => {
  it("an empty list validates, and carries no message", () => {
    const r = validateDraft(draft({ workModels: [] }));
    expect(r.ok).toBe(true);
    expect(Object.keys(r.errors)).toEqual([]);
  });

  it("one selection still validates", () => {
    expect(validateDraft(draft({ workModels: ["remote"] })).ok).toBe(true);
  });

  it("the other rules still block", () => {
    const r = validateDraft(draft({ workModels: [], minSalary: -5 }));
    expect(r.ok).toBe(false);
    expect(r.errors.minSalary).toBeTruthy();
  });
});
