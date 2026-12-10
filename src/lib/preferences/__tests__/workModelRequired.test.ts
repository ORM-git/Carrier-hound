import { describe, it, expect } from "vitest";
import { validateDraft, type PreferencesDraft } from "../model";

// Owner decision, 10 Dec: the sheet's "Please select at least one work model" used to be display-only and UPDATE
// applied with every box unchecked. It blocks now.
function draft(over: Partial<PreferencesDraft> = {}): PreferencesDraft {
  return {
    roles: ["Engineering"],
    excludedTitles: [],
    workModels: ["remote"],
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

describe("validateDraft: work model", () => {
  it("blocks when no work model is selected, with the message the sheet shows", () => {
    const r = validateDraft(draft({ workModels: [] }));
    expect(r.ok).toBe(false);
    expect(r.errors.workModels).toBe("Please select at least one work model.");
  });

  it("passes with one selected", () => {
    expect(validateDraft(draft({ workModels: ["remote"] })).ok).toBe(true);
  });

  it("does not disturb the other rules", () => {
    const r = validateDraft(draft({ workModels: [], minSalary: -5 }));
    expect(r.ok).toBe(false);
    expect(r.errors.minSalary).toBeTruthy();
    expect(r.errors.workModels).toBeTruthy();
  });
});
