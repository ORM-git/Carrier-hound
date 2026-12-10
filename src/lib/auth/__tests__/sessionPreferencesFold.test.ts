/**
 * getUserPreferences read count and output identity (perf: the five serial reads folded into one).
 *
 * The fold is only safe if the answer is the same. These tests pin both halves:
 *   1. a normal schema costs ONE user_preferences read;
 *   2. the folded row and the per-slice path (forced by making the folded select fail) return an identical
 *      preferences object for the same row;
 *   3. a genuinely unmigrated schema still degrades one slice at a time instead of blanking everything.
 *
 * Test-only: synthetic rows and a stub client, no network, no database.
 */
import { describe, expect, it } from "vitest";
import { getUserPreferences } from "../session";

const ROW = {
  user_id: "u1",
  roles: ["Engineer"],
  categories: ["Software"],
  experience_level: "senior",
  employment_types: ["full-time"],
  locations: ["Bengaluru"],
  remote_preference: "hybrid",
  work_auth: "citizen",
  min_salary: 2000000,
  salary_currency: "INR",
  daily_digest_opt_in: true,
  onboarding_completed: true,
  eligibility_filter: false,
  updated_at: "2026-12-01T00:00:00.000Z",
  country: "India",
  country_code: "IN",
  deleted_at: null,
  work_models: ["hybrid"],
  date_posted: "7d",
  excluded_titles: ["Intern"],
  included_companies: ["Acme"],
  excluded_companies: ["OldCo"],
  required_years_min: 3,
  required_years_max: 8,
  preferred_skills: ["typescript"],
  excluded_skills: ["php"],
  preferred_industries: ["MNC_BIGTECH"],
  excluded_industries: ["OTHER_STARTUPS"],
  preference_exclusions: { excludeClearance: true, excludeCitizenOnly: false, roleTrack: "ic", excludeStaffingAgencies: true },
};

/**
 * Stub client that records every select it serves.
 * `rejectFolded` fails only the wide select (the one that asks for core and slice columns together), which
 * forces the slow path while every per-slice read still succeeds.
 * `missing` simulates a column that does not exist yet: every select naming it fails with 42703.
 */
function makeClient(row: any, opts: { rejectFolded?: boolean; missing?: RegExp } = {}) {
  const calls: string[] = [];
  const client = {
    from(table: string) {
      let cols = "";
      const run = () => {
        calls.push(`${table}:${cols}`);
        const missingMatch = opts.missing ? cols.match(opts.missing) : null;
        if (missingMatch) {
          return {
            data: null,
            error: { code: "42703", message: `column user_preferences.${missingMatch[0]} does not exist` },
          };
        }
        if (opts.rejectFolded && cols.includes("roles") && cols.includes("preference_exclusions")) {
          return {
            data: null,
            error: { code: "42703", message: "column user_preferences.required_years_min does not exist" },
          };
        }
        return { data: row, error: null };
      };
      const chain: any = {
        select(c: string) {
          cols = c;
          return chain;
        },
        eq() {
          return chain;
        },
        is() {
          return chain;
        },
        maybeSingle() {
          return Promise.resolve(run());
        },
      };
      return chain;
    },
  };
  return { client, calls };
}

describe("getUserPreferences: one read, same answer", () => {
  it("reads user_preferences once for a migrated schema", async () => {
    const { client, calls } = makeClient(ROW);
    const prefs = await getUserPreferences("u1", client);
    expect(calls).toHaveLength(1);
    expect(calls[0].startsWith("user_preferences:")).toBe(true);
    expect(prefs.roles).toEqual(["Engineer"]);
    expect(prefs.onboardingCompleted).toBe(true);
    expect(prefs.feedConstraintsAvailable).toBe(true);
    expect(prefs.advancedPreferencesAvailable).toBe(true);
    expect(prefs.preferenceExclusionsAvailable).toBe(true);
  });

  it("returns exactly what the per-slice path returns for the same row", async () => {
    const folded = await getUserPreferences("u1", makeClient(ROW).client);
    const { client: slowClient, calls: slowCalls } = makeClient(ROW, { rejectFolded: true });
    const slow = await getUserPreferences("u1", slowClient);
    // The slow path is the code that shipped before the fold: one failed folded read, core read, four slices.
    expect(slowCalls.length).toBeGreaterThan(1);
    expect(slow.feedConstraintsAvailable).toBe(true);
    expect(slow.advancedPreferencesAvailable).toBe(true);
    expect(slow).toEqual(folded);
  });

  it("still degrades one slice at a time when a slice column does not exist", async () => {
    const { client } = makeClient(ROW, { missing: /required_years_min/ });
    const prefs = await getUserPreferences("u1", client);
    // Advanced slice unavailable, everything else intact: no blanking of the other preferences.
    expect(prefs.advancedPreferencesAvailable).toBe(false);
    expect(prefs.requiredYearsMin).toBeUndefined();
    expect(prefs.roles).toEqual(["Engineer"]);
    expect(prefs.minSalary).toBe(2000000);
    expect(prefs.feedConstraintsAvailable).toBe(true);
    expect(prefs.preferredIndustries).toEqual(["MNC_BIGTECH"]);
    expect(prefs.preferenceExclusionsAvailable).toBe(true);
  });

  it("returns blank preferences for a soft-deleted row without touching the slices", async () => {
    const { client, calls } = makeClient({ ...ROW, deleted_at: "2026-12-02T00:00:00.000Z" });
    const prefs = await getUserPreferences("u1", client);
    expect(calls).toHaveLength(1);
    expect(prefs.roles).toEqual([]);
    expect(prefs.onboardingCompleted).toBe(false);
  });

  it("returns blank preferences and reads once when the user has no row yet", async () => {
    const { client, calls } = makeClient(null);
    const prefs = await getUserPreferences("u1", client);
    expect(calls).toHaveLength(1);
    expect(prefs.roles).toEqual([]);
    expect(prefs.locations).toEqual([]);
  });
});
