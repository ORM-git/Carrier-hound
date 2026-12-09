import { describe, expect, it } from "vitest";
import { getUserPreferences } from "../session";

/**
 * Owner measured five sequential user_preferences round trips (1.33s-2.74s) before the feed request
 * started. They are all columns of one row, so a normal schema must read them once. The per-group reads
 * stay as the fallback for a schema that is missing a group.
 */
function fakeClient(handler: (cols: string) => { data: any; error: any }) {
  const selects: string[] = [];
  const client = {
    from(table: string) {
      expect(table).toBe("user_preferences");
      let cols = "";
      const builder: any = {
        select(c: string) { cols = c; selects.push(c); return builder; },
        eq() { return builder; },
        is() { return builder; },
        async maybeSingle() { return handler(cols); },
      };
      return builder;
    },
  };
  return { client, selects };
}

const ROW = {
  roles: ["Data Analyst"],
  categories: ["data"],
  experience_level: "mid",
  employment_types: ["full-time"],
  locations: ["Bengaluru"],
  remote_preference: "hybrid",
  work_auth: "Authorized",
  country: "India",
  country_code: "IN",
  min_salary: 1800000,
  salary_currency: "INR",
  eligibility_filter: true,
  onboarding_completed: true,
  deleted_at: null,
  work_models: ["hybrid"],
  date_posted: "week",
  excluded_titles: ["Intern"],
  included_companies: ["Acme"],
  excluded_companies: ["Globex"],
  required_years_min: 3,
  required_years_max: 6,
  preferred_skills: ["sql"],
  excluded_skills: ["php"],
  preferred_industries: ["MNC_BIGTECH"],
  excluded_industries: ["OTHER_STARTUPS"],
  preference_exclusions: { excludeClearance: true, roleTrack: "ic" },
};

describe("user preferences load in one round trip", () => {
  it("reads the whole row once and maps every column group", async () => {
    const { client, selects } = fakeClient(() => ({ data: ROW, error: null }));
    const prefs = await getUserPreferences("u1", client);
    expect(selects).toHaveLength(1);
    expect(prefs.roles).toEqual(["Data Analyst"]);
    expect(prefs.countryCode).toBe("IN");
    expect(prefs.requiredYearsMin).toBe(3);
    expect(prefs.preferredSkills).toEqual(["sql"]);
    expect(prefs.preferredIndustries).toEqual(["MNC_BIGTECH"]);
    expect(prefs.excludedIndustries).toEqual(["OTHER_STARTUPS"]);
    expect(prefs.excludedCompanies).toEqual(["Globex"]);
    expect(prefs.preferenceExclusions).toMatchObject({ excludeClearance: true, roleTrack: "ic" });
    expect(prefs.advancedPreferencesAvailable).toBe(true);
    expect(prefs.feedConstraintsAvailable).toBe(true);
    expect(prefs.preferenceExclusionsAvailable).toBe(true);
  });

  it("no row yet is one read and blank preferences", async () => {
    const { client, selects } = fakeClient(() => ({ data: null, error: null }));
    const prefs = await getUserPreferences("u2", client);
    expect(selects).toHaveLength(1);
    expect(prefs.roles).toEqual([]);
  });

  it("a soft-deleted row is one read and blank preferences", async () => {
    const { client, selects } = fakeClient(() => ({ data: { ...ROW, deleted_at: "2026-11-20" }, error: null }));
    const prefs = await getUserPreferences("u3", client);
    expect(selects).toHaveLength(1);
    expect(prefs.roles).toEqual([]);
  });

  it("an unmigrated schema falls back to the per-group reads and still loads the base row", async () => {
    const { client, selects } = fakeClient((cols) => {
      if (cols.includes("preference_exclusions")) {
        return { data: null, error: { code: "42703", message: "column user_preferences.preference_exclusions does not exist" } };
      }
      return { data: ROW, error: null };
    });
    const prefs = await getUserPreferences("u4", client);
    expect(selects.length).toBeGreaterThan(1);
    expect(prefs.roles).toEqual(["Data Analyst"]);
    expect(prefs.requiredYearsMin).toBe(3);
    // The per-group exclusion read returns no keys on a failed read (unchanged behaviour).
    expect(prefs.preferenceExclusions).toBeUndefined();
  });
});
