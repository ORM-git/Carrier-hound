/**
 * Door two (20 Dec): a resume replaced through onboarding Step 2 lands in public.onboarding_resume_profiles and
 * nowhere else, so /profile - which reads public.candidate_profiles - kept serving the previous resume's skills.
 * These cells pin the commit-point sync and, just as importantly, the limits that keep it from becoming a data-loss
 * bug: only the columns a parse carries, only when the parse is strictly newer, never at upload.
 *
 * The fake client checks every `.select()` against the columns the table actually has (@/lib/__tests__/helpers/supabaseColumns).
 * Without that, this suite was green while the sync selected `updated_at` from onboarding_resume_profiles - a column
 * the table has never had - so every call returned "skipped-no-parse" and no resume ever reached /profile from
 * onboarding. A fake that answers any select with data cannot fail, and a cell that cannot fail proves nothing.
 */
import { describe, expect, it } from "vitest";
import { syncParsedResumeFactsAtCommit } from "@/lib/auth/onboarding";
import { calculateProfileCompletion } from "@/lib/resume/completion";
import { profileFromCandidateRow } from "@/lib/onboarding/resumeProfile";
import type { CandidateProfile } from "@/lib/resume/types";
import { selectColumnsError } from "@/lib/__tests__/helpers/supabaseColumns";

type Rows = { parse?: any; candidate?: any };

function makeClient(rows: Rows, writeError: any = null) {
  const upserts: Array<{ table: string; row: any }> = [];
  const selects: Array<{ table: string; columns: string }> = [];
  const client: any = {
    from(table: string) {
      let columns = "";
      const b: any = {};
      b.select = (list: string) => {
        columns = list;
        selects.push({ table, columns: list });
        return b;
      };
      b.eq = () => b;
      b.maybeSingle = async () => {
        const bad = selectColumnsError(table, columns);
        if (bad) return { data: null, error: bad };
        return {
          data: table === "onboarding_resume_profiles" ? rows.parse ?? null : rows.candidate ?? null,
          error: null,
        };
      };
      b.upsert = (row: any) => {
        upserts.push({ table, row });
        return { error: writeError };
      };
      b.then = (res: any) => Promise.resolve({ data: null, error: null }).then(res);
      return b;
    },
  };
  return { client, upserts, selects };
}

const USER = "u-1";
const OLD = "2026-12-20T07:00:00.000Z";
const NEW = "2026-12-20T07:30:00.000Z";

const EXPERIENCE = [
  {
    id: "e1",
    company: "Example Corp",
    role: "Marketing Manager",
    startDate: "2020-01",
    endDate: "present",
    bullets: ["Grew organic traffic"],
  },
];

const parseRow = (parsedAt: string, overrides: any = {}) => ({
  parse_status: "parsed",
  parsed_at: parsedAt,
  profile: {
    name: "Asha Rao",
    headline: "Marketing Manager",
    skills: ["Brand strategy", "SEO", "copywriting"],
    location: "Mumbai, India",
    experience: EXPERIENCE,
    education: [{ year: "2017", degree: "MBA Marketing", institution: "Symbiosis" }],
    jobTitles: ["Marketing Manager"],
    preferredRoles: ["Marketing Manager"],
    yearsOfExperience: 6.1,
    ...overrides,
  },
});

/** The row the sync wrote, mapped the way /profile's read maps a candidate_profiles row. */
function profileFromWrittenRow(row: any): CandidateProfile {
  return {
    name: row.name ?? "",
    email: "",
    phone: "",
    headline: row.headline ?? "",
    summary: row.summary ?? "",
    skills: row.skills ?? [],
    experience: row.experience_json ?? [],
    education: row.education_json ?? [],
    certifications: [],
    confirmedAt: row.confirmed_at,
    updatedAt: row.updated_at,
  };
}

describe("commit-point sync of parsed resume facts", () => {
  it("every select names columns the table has", async () => {
    const { client, selects } = makeClient({ parse: parseRow(NEW) });
    await syncParsedResumeFactsAtCommit(client, USER);
    expect(selects.length).toBeGreaterThan(0);
    for (const { table, columns } of selects) {
      expect({ table, columns, error: selectColumnsError(table, columns) }).toEqual({ table, columns, error: null });
    }
  });

  it("after a first-resume commit the profile shows the roles as well as the skills", async () => {
    const { client, upserts } = makeClient({ parse: parseRow(NEW) });
    await expect(syncParsedResumeFactsAtCommit(client, USER)).resolves.toBe("updated");

    const candidate = profileFromWrittenRow(upserts[0].row);
    // What the reader sees on the profile: the roles they read on the resume, not an empty Work Experience block.
    expect(candidate.experience.map((item: any) => item.role)).toEqual(["Marketing Manager"]);
    expect(candidate.skills).toEqual(["Brand strategy", "SEO", "copywriting"]);

    // What the scorer reads: job titles come from experience_json, so a dropped experience is a silently unranked reader.
    expect(profileFromCandidateRow(upserts[0].row).jobTitles).toContain("Marketing Manager");

    // What the profile page counts: a resume is present, so step 1 is ticked instead of the account reading 0%.
    const completion = calculateProfileCompletion({
      candidate,
      preferences: { onboardingCompleted: true },
      savedJobIds: ["job-1"],
    });
    expect(completion.hasResume).toBe(true);
    expect(completion.completionPercentage).toBe(100);
  });

  it("a first resume's profile carries the name and headline the parse read", async () => {
    const { client, upserts } = makeClient({ parse: parseRow(NEW) });
    await expect(syncParsedResumeFactsAtCommit(client, USER)).resolves.toBe("updated");
    const candidate = profileFromWrittenRow(upserts[0].row);
    expect(candidate.name).toBe("Asha Rao");
    expect(candidate.headline).toBe("Marketing Manager");
  });

  it("a newer parse updates the facts a parse actually carries, and nothing else", async () => {
    const { client, upserts } = makeClient({
      parse: parseRow(NEW),
      candidate: {
        confirmed_at: OLD,
        updated_at: OLD,
        headline: "Backend Engineer",
        summary: "Mine",
        experience_json: [{ company: "X" }],
      },
    });
    await expect(syncParsedResumeFactsAtCommit(client, USER)).resolves.toBe("updated");
    expect(upserts).toHaveLength(1);
    const row = upserts[0].row;
    expect(upserts[0].table).toBe("candidate_profiles");
    expect(row.skills).toEqual(["Brand strategy", "SEO", "copywriting"]);
    expect(row.location).toBe("Mumbai, India");
    expect(row.education_json).toEqual([{ year: "2017", degree: "MBA Marketing", institution: "Symbiosis" }]);
    // The curated half is untouched: an existing row keeps its headline, summary and the roles the reader curated, so
    // this can never blank them. This is the assertion that keeps the fix from being a data-loss bug in the other
    // direction.
    expect(row.headline).toBeUndefined();
    expect(row.summary).toBeUndefined();
    expect(row.experience_json).toBeUndefined();
    expect(row.name).toBeUndefined();
    // An existing row keeps the confirmation the reader gave it.
    expect(row.confirmed_at).toBeUndefined();
  });

  it("an older parse leaves a newer confirmed row alone", async () => {
    const { client, upserts } = makeClient({ parse: parseRow(OLD), candidate: { confirmed_at: NEW, updated_at: NEW } });
    await expect(syncParsedResumeFactsAtCommit(client, USER)).resolves.toBe("skipped-newer-confirmed");
    expect(upserts).toHaveLength(0);
  });

  it("equal timestamps skip rather than pick a side", async () => {
    const { client, upserts } = makeClient({ parse: parseRow(NEW), candidate: { confirmed_at: NEW, updated_at: NEW } });
    await expect(syncParsedResumeFactsAtCommit(client, USER)).resolves.toBe("skipped-newer-confirmed");
    expect(upserts).toHaveLength(0);
  });

  it("a first resume creates the row with the confirmation stamp the profile read requires", async () => {
    const { client, upserts } = makeClient({ parse: parseRow(NEW) });
    await expect(syncParsedResumeFactsAtCommit(client, USER)).resolves.toBe("updated");
    expect(upserts[0].row.confirmed_at).toBe(NEW);
  });

  it("a failed parse is not facts", async () => {
    const { client, upserts } = makeClient({ parse: { ...parseRow(NEW), parse_status: "failed" } });
    await expect(syncParsedResumeFactsAtCommit(client, USER)).resolves.toBe("skipped-no-parse");
    expect(upserts).toHaveLength(0);
  });

  it("a write failure is reported, not swallowed as success", async () => {
    const { client } = makeClient({ parse: parseRow(NEW) }, { code: "42501", message: "denied" });
    await expect(syncParsedResumeFactsAtCommit(client, USER)).resolves.toBe("skipped-write-failed");
  });
});
