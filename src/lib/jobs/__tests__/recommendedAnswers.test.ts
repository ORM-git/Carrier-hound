/**
 * The route's answers are built in one place (buildRecommendedAnswers, used by route.ts). These cases pin the half that
 * costs the reader rows: a saved value they cleared on this visit must not come back from the saved row.
 *
 * Both directions are asserted. The second half - without clearedSaved the saved values ARE applied - is what stops
 * anyone "fixing" this by never applying the saved profile at all.
 */
import { describe, it, expect } from "vitest";
import { buildRecommendedAnswers } from "@/lib/jobs/recommendedAnswers";
import { parseClearedSaved } from "@/lib/preferences/clearedSaved";
import type { OnboardingAnswers } from "@/lib/jobs/recommendations";

const SAVED: OnboardingAnswers = {
  roles: ["Frontend Developer"],
  experienceLevel: "senior",
  remotePreference: "remote",
  locations: ["India"],
  employmentTypes: ["full-time"],
  categories: ["engineering"],
  minSalary: 1200000,
  salaryCurrency: "INR",
  country: "India",
  countryCode: "IN",
};

const NO_PARAMS = {
  queryRoles: "",
  queryExperience: "",
  queryRemote: "",
  queryLocations: "",
  queryEmployment: "",
  queryMinSalary: "",
  querySalaryCurrency: "",
  queryCountry: "",
  queryCountryCode: "",
};

const build = (clearedSaved: string) =>
  buildRecommendedAnswers({ ...NO_PARAMS, clearedSaved: parseClearedSaved(clearedSaved), dbAnswers: SAVED });

describe("a cleared saved value does not come back from the saved row", () => {
  it("applies the saved level, floor and country when nothing was cleared", () => {
    const a = build("");
    expect(a.experienceLevel).toBe("senior");
    expect(a.minSalary).toBe(1200000);
    expect(a.countryCode).toBe("IN");
  });

  it("drops all three when clearedSaved names them", () => {
    const a = build("minSalary,level,countryCode");
    expect(a.experienceLevel).toBeNull();
    expect(a.minSalary).toBeNull();
    expect(a.countryCode).toBeNull();
  });

  it("clears only the named value, not the rest of the saved profile", () => {
    const a = build("minSalary");
    expect(a.minSalary).toBeNull();
    expect(a.experienceLevel).toBe("senior");
    expect(a.countryCode).toBe("IN");
    expect(a.roles).toEqual(["Frontend Developer"]);
  });

  it("an explicit request value still wins over a clear", () => {
    const a = buildRecommendedAnswers({
      ...NO_PARAMS,
      queryMinSalary: "800000",
      queryCountryCode: "US",
      clearedSaved: parseClearedSaved("minSalary,countryCode"),
      dbAnswers: SAVED,
    });
    expect(a.minSalary).toBe(800000);
    expect(a.countryCode).toBe("US");
  });
});
