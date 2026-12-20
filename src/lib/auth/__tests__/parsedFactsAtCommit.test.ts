/**
 * Door two (20 Dec): a resume replaced through onboarding Step 2 lands in public.onboarding_resume_profiles and
 * nowhere else, so /profile - which reads public.candidate_profiles - kept serving the previous resume's skills.
 * These cells pin the commit-point sync and, just as importantly, the three limits that keep it from becoming a
 * data-loss bug: only the columns a parse carries, only when the parse is strictly newer, never at upload.
 */
import { describe, expect, it } from "vitest";
import { syncParsedResumeFactsAtCommit } from "@/lib/auth/onboarding";

type Rows = { parse?: any; candidate?: any };

function makeClient(rows: Rows, writeError: any = null) {
  const upserts: Array<{ table: string; row: any }> = [];
  const client: any = {
    from(table: string) {
      const b: any = {};
      b.select = () => b;
      b.eq = () => b;
      b.maybeSingle = async () => ({
        data: table === "onboarding_resume_profiles" ? rows.parse ?? null : rows.candidate ?? null,
        error: null,
      });
      b.upsert = (row: any) => {
        upserts.push({ table, row });
        return { error: writeError };
      };
      b.then = (res: any) => Promise.resolve({ data: null, error: null }).then(res);
      return b;
    },
  };
  return { client, upserts };
}

const USER = "u-1";
const OLD = "2026-12-20T07:00:00.000Z";
const NEW = "2026-12-20T07:30:00.000Z";

const parseRow = (updatedAt: string, overrides: any = {}) => ({
  parse_status: "parsed",
  updated_at: updatedAt,
  profile: {
    skills: ["Brand strategy", "SEO", "copywriting"],
    location: "Mumbai, India",
    education: [{ year: "2017", degree: "MBA Marketing", institution: "Symbiosis" }],
    jobTitles: ["Marketing Manager"],
    preferredRoles: ["Marketing Manager"],
    yearsOfExperience: 6.1,
    ...overrides,
  },
});

describe("commit-point sync of parsed resume facts", () => {
  it("a newer parse updates the facts a parse actually carries, and nothing else", async () => {
    const { client, upserts } = makeClient({
      parse: parseRow(NEW),
      candidate: { confirmed_at: OLD, updated_at: OLD, headline: "Backend Engineer", summary: "Mine", experience_json: [{ company: "X" }] },
    });
    await expect(syncParsedResumeFactsAtCommit(client, USER)).resolves.toBe("updated");
    expect(upserts).toHaveLength(1);
    const row = upserts[0].row;
    expect(upserts[0].table).toBe("candidate_profiles");
    expect(row.skills).toEqual(["Brand strategy", "SEO", "copywriting"]);
    expect(row.location).toBe("Mumbai, India");
    expect(row.education_json).toEqual([{ year: "2017", degree: "MBA Marketing", institution: "Symbiosis" }]);
    // The curated half is untouched: a parse has no headline, summary or experience to offer, so it must not blank
    // them. This is the assertion that keeps the fix from being a data-loss bug in the other direction.
    expect(row.headline).toBeUndefined();
    expect(row.summary).toBeUndefined();
    expect(row.experience_json).toBeUndefined();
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
