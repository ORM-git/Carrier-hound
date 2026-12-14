// Owner, 11 Dec: the feed sat behind five sequential reads of user_preferences on every load - the base row,
// then the feed constraints, the advanced columns, the industries and the exclusions, each awaited after the
// last. One load now issues exactly one read. The per-slice readers stay as the fallback for a schema that has
// not been migrated, where a missing column must degrade only its own slice; the second case here pins that
// the fallback still answers preferences instead of blanking them.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { getUserPreferences } from "../auth/session";

const SESSION_TS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../auth/session.ts");

type Result = { data?: any; error?: any };
type Call = { table: string; cols: string };

function fakeClient(respond: (call: Call, n: number) => Result) {
  const calls: Call[] = [];
  return {
    calls,
    client: {
      from(table: string) {
        const call: Call = { table, cols: "" };
        const builder: any = {
          select(cols: string) {
            call.cols = cols;
            return builder;
          },
          eq() {
            return builder;
          },
          is() {
            return builder;
          },
          maybeSingle() {
            calls.push(call);
            const r = respond(call, calls.length);
            return Promise.resolve({ data: r.data ?? null, error: r.error ?? null });
          },
        };
        return builder;
      },
    },
  };
}

const FULL_ROW = {
  roles: ["Full-Stack Developer"],
  categories: ["engineering"],
  experience_level: "mid",
  employment_types: ["full-time"],
  locations: ["Bengaluru"],
  remote_preference: "remote",
  work_auth: "citizen",
  min_salary: 1800000,
  salary_currency: "INR",
  daily_digest_opt_in: true,
  onboarding_completed: true,
  eligibility_filter: true,
  updated_at: "2026-01-01T00:00:00.000Z",
  country: "IN",
  country_code: "IN",
  deleted_at: null,
  work_models: ["remote"],
  date_posted: "7d",
  excluded_titles: ["Sales"],
  included_companies: [],
  excluded_companies: [],
  required_years_min: 2,
  required_years_max: 6,
  preferred_skills: ["React"],
  excluded_skills: ["PHP"],
  included_skills: ["TypeScript"],
  preferred_industries: ["MNC_BIGTECH"],
  excluded_industries: [],
  preference_exclusions: { excludeClearance: true, excludeCitizenOnly: false, roleTrack: "ic", excludeStaffingAgencies: true },
};

const isWideRead = (cols: string) => cols.includes("preference_exclusions") && cols.includes("work_models") && cols.includes("roles");

const MAPPER_NAMES = [
  "mapBasePreferenceRow",
  "mapFeedConstraintColumns",
  "mapAdvancedColumns",
  "mapIndustryColumns",
  "mapPreferenceExclusionColumns",
  "mapIncludedSkillsColumns",
];

/** One top-level function's source: from its `function` line to the next top-level function. */
function functionBody(source: string, name: string): string {
  const start = source.indexOf(`function ${name}(`);
  if (start < 0) throw new Error(`mapper ${name} not found in session.ts`);
  const rest = source.slice(start);
  const end = rest.slice(1).search(/\n(?:export )?(?:async )?function /);
  return end < 0 ? rest : rest.slice(0, end + 1);
}

describe("one load, one user_preferences read", () => {
  it("reads the row once and maps every slice from it", async () => {
    const { client, calls } = fakeClient(() => ({ data: FULL_ROW }));
    const prefs = await getUserPreferences("user-1", client);

    expect(calls.length).toBe(1);
    expect(calls[0].table).toBe("user_preferences");
    expect(isWideRead(calls[0].cols)).toBe(true);

    // Every slice came back from that one row, not from a follow-up read.
    expect(prefs.roles).toEqual(["Full-Stack Developer"]);
    expect(prefs.salaryCurrency).toBe("INR");
    expect(prefs.workModels).toEqual(["remote"]);
    expect(prefs.feedConstraintsAvailable).toBe(true);
    expect(prefs.excludedTitles).toEqual(["Sales"]);
    expect(prefs.requiredYearsMin).toBe(2);
    expect(prefs.requiredYearsMax).toBe(6);
    expect(prefs.advancedPreferencesAvailable).toBe(true);
    expect(prefs.preferredIndustries).toEqual(["MNC_BIGTECH"]);
    expect(prefs.preferenceExclusions?.excludeClearance).toBe(true);
    expect(prefs.preferenceExclusionsAvailable).toBe(true);
    expect(prefs.includedSkills).toEqual(["TypeScript"]);
  });

  // QA, 11 Dec: the pin above guards one direction only - a mapper that reads a column the select lacks fails
  // at once. The reverse had no guard, so deleting a mapper's read line (preferredSkills, say) left the field
  // silently unmapped and every test stayed green. This one closes that direction: every column the one read
  // asks for has to be named by one of the five mappers. deleted_at is the single exception - getUserPreferences
  // reads it itself, before the mappers run, to skip a soft-deleted row.
  it("names every column the one read asks for in a mapper, so a dropped read fails", async () => {
    const { client, calls } = fakeClient(() => ({ data: FULL_ROW }));
    await getUserPreferences("user-1", client);

    const columns = calls[0].cols.split(",").map((c) => c.trim()).filter(Boolean);
    expect(columns.length).toBeGreaterThan(20);

    const source = fs.readFileSync(SESSION_TS, "utf8");
    const bodies = MAPPER_NAMES.map((name) => functionBody(source, name));

    const READ_OUTSIDE_A_MAPPER = new Set(["deleted_at"]);
    const unread = columns.filter(
      (col) =>
        !READ_OUTSIDE_A_MAPPER.has(col) &&
        !bodies.some((body) => new RegExp(`\\b(?:row|data)\\??\\.${col}\\b`).test(body))
    );

    expect(unread).toEqual([]);
  });

  it("still answers preferences on an unmigrated schema, one slice at a time", async () => {
    const { client, calls } = fakeClient((call) => {
      if (isWideRead(call.cols)) return { error: { code: "42703", message: "column user_preferences.work_models does not exist" } };
      if (call.cols.includes("deleted_at")) return { error: { code: "42703", message: "column user_preferences.deleted_at does not exist" } };
      if (call.cols.includes("roles")) {
        return {
          data: {
            roles: ["Backend Developer"],
            categories: [],
            experience_level: "senior",
            employment_types: [],
            locations: [],
            remote_preference: "any",
            work_auth: null,
            min_salary: null,
            salary_currency: null,
            daily_digest_opt_in: false,
            onboarding_completed: false,
            eligibility_filter: true,
            updated_at: "2026-01-01T00:00:00.000Z",
          },
        };
      }
      // Every slice column is missing on this schema: each slice reports itself unavailable, on its own.
      return { error: { code: "42703", message: `column ${call.cols} does not exist` } };
    });

    const prefs = await getUserPreferences("user-1", client);

    expect(prefs.roles).toEqual(["Backend Developer"]);
    expect(prefs.experienceLevel).toBe("senior");
    expect(prefs.feedConstraintsAvailable).toBe(false);
    expect(prefs.advancedPreferencesAvailable).toBe(false);
    expect(prefs.preferenceExclusionsAvailable).toBeFalsy();
    // The fallback is the old path: the base row, then each slice on its own.
    expect(calls.length).toBeGreaterThan(1);
  });
});
