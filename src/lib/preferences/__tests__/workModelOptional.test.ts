import { describe, it, expect } from "vitest";
import { validateDraft, type PreferencesDraft } from "../model";

// Regression guard, not evidence of a save-path change: model.ts has no work-model rule and never did, and Update is
// only disabled while a save is pending, so an empty work model already saved as no filter. What these pin is that
// nobody re-adds the rule. The real change on 10 Dec was the sheet's misleading "Please select at least one work
// model" line going away, because an empty work model means "no work-model filter", exactly like an empty job type.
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
