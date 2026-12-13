// Titleless categories in the preferences draft (owner, 13 Dec "kardo"): a category with no job titles in the
// taxonomy has no role that could express it, so the draft holds it as a category and the save writes it to
// `categories` itself. The rule these tests pin: a category the reader picked survives the save, and nothing
// turns it into a role.
import { describe, expect, it } from "vitest";
import { activeCount, draftFromPreferences, groupCounts, preferencesFromDraft } from "../model";
import { emptyUserPreferences, type UserPreferences } from "@/lib/auth/types";
import { TITLELESS_CATEGORY_VALUES, isTitlelessCategoryValue, jobFunctionLabel } from "@/lib/jobs/jobFunctions";

const prefs = (over: Partial<UserPreferences> = {}): UserPreferences => ({
  ...emptyUserPreferences(),
  onboardingCompleted: true,
  ...over,
});

describe("titleless categories", () => {
  it("are the six the role picker cannot express, each with a label", () => {
    expect([...TITLELESS_CATEGORY_VALUES]).toEqual(["other", "education", "logistics", "construction-trades", "hospitality", "retail"]);
    for (const id of TITLELESS_CATEGORY_VALUES) {
      expect(isTitlelessCategoryValue(id)).toBe(true);
      expect(jobFunctionLabel(id)).not.toBe(id); // a real label, not the raw slug
    }
    expect(isTitlelessCategoryValue("engineering")).toBe(false);
  });

  it("a picked category is read back into the draft and saved as itself, with no invented role", () => {
    const draft = draftFromPreferences(prefs({ roles: [], categories: ["other"] }));
    expect(draft.roles).toEqual([]);
    expect(draft.directCategories).toEqual(["other"]);
    const saved = preferencesFromDraft(prefs({ roles: [] }), draft);
    expect(saved.roles).toEqual([]);
    expect(saved.categories).toEqual(["other"]);
  });

  it("joins the categories the saved roles already produce, without duplicating them", () => {
    const draft = draftFromPreferences(prefs({ roles: ["Frontend Developer"], categories: ["engineering", "retail"] }));
    expect(draft.directCategories).toEqual(["retail"]);
    const saved = preferencesFromDraft(prefs({ roles: ["Frontend Developer"] }), draft);
    expect(saved.categories).toEqual(["engineering", "retail"]);
    // A role keeps mapping to its category, and the picked one is not re-derived from a role.
    expect(saved.roles).toEqual(["Frontend Developer"]);
  });

  it("drops a stored category nothing can express any more, the same way a stale category was dropped before", () => {
    const draft = draftFromPreferences(prefs({ roles: [], categories: ["data", "other"] }));
    expect(draft.directCategories).toEqual(["other"]);
    expect(preferencesFromDraft(prefs({ roles: [] }), draft).categories).toEqual(["other"]);
  });

  it("counts each picked category as one selected preference", () => {
    const draft = draftFromPreferences(prefs({ categories: ["other", "retail"] }));
    expect(groupCounts(draft, true, false).basic).toBe(2);
    expect(activeCount(draft, true, false)).toBe(2);
  });

  it("survives a round trip: save, re-open, save again is stable", () => {
    const first = preferencesFromDraft(prefs({ roles: [] }), draftFromPreferences(prefs({ categories: ["other", "hospitality"] })));
    const second = preferencesFromDraft(first, draftFromPreferences(first));
    expect(second.categories).toEqual(["other", "hospitality"]);
    expect(second.roles).toEqual([]);
  });
});
