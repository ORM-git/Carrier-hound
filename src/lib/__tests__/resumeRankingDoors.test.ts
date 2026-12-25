import { describe, expect, it } from "vitest";
import { loadResumeProfileForRanking } from "@/lib/onboarding/resumeParse";
import { profileFromCandidateRow, EMPTY_RESUME_PROFILE } from "@/lib/onboarding/resumeProfile";
import { selectColumnsError } from "@/lib/__tests__/helpers/supabaseColumns";
import { scoreJobRecommendation, type OnboardingAnswers } from "@/lib/jobs/recommendations";

const UID = "11111111-2222-3333-4444-555555555555";
const PATH = `${UID}/onboarding/1.pdf`;

const answers: OnboardingAnswers = {
  roles: ["Product Analyst"],
  experienceLevel: "mid",
  remotePreference: "any",
  employmentTypes: ["full-time"],
  locations: ["India"],
  country: "India",
  countryCode: "IN",
};

const job: any = {
  id: "rank-1",
  title: "Data Analyst",
  company: "Fixture",
  location: "Bengaluru, India",
  country: "India",
  country_code: "IN",
  remote: false,
  job_type: "full-time",
  category: "data",
  posted_at: new Date().toISOString(),
  skills: ["SQL", "Python", "Tableau"],
  description: "We need SQL, Python and Tableau to build dashboards.",
};

function fakeAdmin(opts: {
  candidate?: Record<string, any> | null;
  onboardingProfile?: Record<string, any> | null;
  pointer?: Record<string, any> | null;
  failTables?: string[];
  /** Per-table delay before the read answers. Used to prove the door preference does not depend on which one wins. */
  delayMs?: Record<string, number>;
}) {
  const fail = new Set(opts.failTables ?? []);
  return {
    from: (table: string) => {
      // Row 242: this fake used to answer any select with data, so a column the real schema does not have read exactly
      // like one that does. Every select now goes through the shared column guard, so the next wrong column fails here.
      let columns = "";
      const builder: any = {
        select: (list: string) => {
          columns = list;
          return builder;
        },
        eq: () => builder,
        maybeSingle: async () => {
          const unknown = selectColumnsError(table, columns);
          if (unknown) return { data: null, error: unknown };
          const wait = opts.delayMs?.[table];
          if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
          if (fail.has(table)) return { data: null, error: { code: "42P01", message: `relation "${table}" does not exist` } };
          if (table === "onboarding_resume_profiles") return { data: opts.onboardingProfile ?? null, error: null };
          if (table === "onboarding_resume_uploads") return { data: opts.pointer ?? null, error: null };
          if (table === "candidate_profiles") return { data: opts.candidate ?? null, error: null };
          return { data: null, error: null };
        },
      };
      return builder;
    },
  } as any;
}

const candidateRow = (over: Record<string, any> = {}) => ({
  confirmed_at: "2026-11-20T00:00:00Z",
  headline: "Data Analyst",
  location: "Bengaluru",
  skills: ["SQL", "Python", "Tableau"],
  experience_json: [{ role: "Data Analyst", startDate: "2020-01", endDate: "2024-01" }],
  education_json: [],
  ...over,
});

describe("profileFromCandidateRow maps the Resume-page door onto the ranking signals", () => {
  it("takes skills, headline and experience roles, and derives years from the dates", () => {
    const profile = profileFromCandidateRow(candidateRow());
    expect(profile.skills).toEqual(["SQL", "Python", "Tableau"]);
    expect(profile.jobTitles).toEqual(["Data Analyst"]);
    expect(profile.preferredRoles).toContain("Data Analyst");
    expect(profile.yearsOfExperience).toBeGreaterThan(3.5);
    expect(profile.location).toBe("Bengaluru");
  });

  it("is empty for a row with nothing usable", () => {
    expect(profileFromCandidateRow({})).toEqual(EMPTY_RESUME_PROFILE);
    expect(profileFromCandidateRow(null)).toEqual(EMPTY_RESUME_PROFILE);
  });

  it("a degree row inside experience_json is not employment", () => {
    // Measured on a real account, 14 Dec: a "B.Tech" row with 2014-2018 dates sat in experience_json beside the jobs.
    // Counting it merged the ranges into one run from 2014 and produced 12.6 years for a resume that says 8.4, and put
    // "B.Tech" in the titles that feed the level and field readings. The real job here ends in 2024, so the degree must
    // not stretch the total back to 2014.
    const withDegree = profileFromCandidateRow(
      candidateRow({
        experience_json: [
          { role: "Data Analyst", startDate: "2020-01", endDate: "2024-01" },
          { role: "B.Tech", company: "Computer Science and Engineering", startDate: "2014-08", endDate: "2018-05" },
        ],
      })
    );
    const withoutDegree = profileFromCandidateRow(candidateRow());
    expect(withDegree.yearsOfExperience).toBe(withoutDegree.yearsOfExperience);
    expect(withDegree.jobTitles).toEqual(["Data Analyst"]);
    expect(withDegree.jobTitles.join(" ")).not.toContain("B.Tech");
  });

  it("keeps a job whose title looks like an abbreviation: MS Dynamics Developer is a job", () => {
    const profile = profileFromCandidateRow(
      candidateRow({ experience_json: [{ role: "MS Dynamics Developer", startDate: "2021-01", endDate: "2024-01" }] })
    );
    expect(profile.jobTitles).toEqual(["MS Dynamics Developer"]);
    expect(profile.yearsOfExperience).toBeGreaterThan(2.5);
  });
});

describe("loadResumeProfileForRanking reads both doors", () => {
  it("ranks a resume confirmed on the Resume page: same job, same preferences, before and after", async () => {
    const admin = fakeAdmin({ candidate: candidateRow() });
    const profile = await loadResumeProfileForRanking(admin, UID);
    expect(profile).not.toBeNull();

    const before = scoreJobRecommendation(job, answers);
    const after = scoreJobRecommendation(job, { ...answers, resumeProfile: profile! });

    // Printed so the numbers travel with the change: this is the Resume-page door, which ranked nothing before.
    console.log(`RESUME_PAGE_DOOR before raw=${before.score} reasons=${JSON.stringify(before.reasons)}`);
    console.log(`RESUME_PAGE_DOOR after  raw=${after.score} reasons=${JSON.stringify(after.reasons)}`);

    expect(after.score).toBeGreaterThan(before.score);
    // Owner, 14 Dec: the reason names the part it measured - the resume's skills against the job's list - instead of
    // a generic "matches your resume".
    expect(after.reasons.join(" | ")).toMatch(/Your resume covers 3 of this job's 3 listed skills/);
  });

  // Owner, 16 Dec: the two doors are now read together rather than one after the other, so the preference order has to
  // be proved as a rule instead of a side effect of sequencing. Two cases, both doors holding a usable resume that
  // disagrees with the other: the newer door's answer must win whichever read resolves first.
  it("the newer door's answer wins whichever door resolves first", async () => {
    const rows = {
      candidate: candidateRow({ skills: ["SQL"] }),
      pointer: { storage_path: PATH },
      onboardingProfile: {
        parse_status: "parsed",
        source_storage_path: PATH,
        // Newer than the candidate fixture's confirmed_at (2026-11-20): precedence is freshness, so a cell that means
        // "the onboarding row answers" has to date it newer than the other door, not merely present.
        parsed_at: "2026-12-01T00:00:00Z",
        profile: { ...EMPTY_RESUME_PROFILE, skills: ["COBOL"], jobTitles: ["Mainframe Developer"], preferredRoles: [], yearsOfExperience: 9 },
      },
    };
    // The onboarding pair answers last, so a door order that depended on timing would return the candidate row.
    const onboardingSlow = await loadResumeProfileForRanking(
      fakeAdmin({ ...rows, delayMs: { onboarding_resume_profiles: 30, onboarding_resume_uploads: 30 } }),
      UID
    );
    // And the other way round: the candidate row answers last.
    const candidateSlow = await loadResumeProfileForRanking(
      fakeAdmin({ ...rows, delayMs: { candidate_profiles: 30 } }),
      UID
    );
    for (const profile of [onboardingSlow, candidateSlow]) {
      expect(profile?.skills).toEqual(["COBOL"]);
      expect(profile?.yearsOfExperience).toBe(9);
    }
  });

  // The assertion that stops this being a ranking change wearing a performance hat: a reader with rows in both places
  // gets exactly the object the onboarding door alone produces, field for field.
  it("both doors produce the same object for a reader who has rows in both places", async () => {
    const onboardingProfile = {
      parse_status: "parsed",
      source_storage_path: PATH,
      parsed_at: "2026-12-01T00:00:00Z",
      profile: { ...EMPTY_RESUME_PROFILE, skills: ["COBOL"], jobTitles: ["Mainframe Developer"], preferredRoles: [], yearsOfExperience: 9 },
    };
    const onlyOnboarding = await loadResumeProfileForRanking(
      fakeAdmin({ pointer: { storage_path: PATH }, onboardingProfile }),
      UID
    );
    const bothDoors = await loadResumeProfileForRanking(
      fakeAdmin({ pointer: { storage_path: PATH }, onboardingProfile, candidate: candidateRow() }),
      UID
    );
    expect(bothDoors).toEqual(onlyOnboarding);

    // And the mirror: a reader with only the Resume-page row gets exactly what that door produces on its own.
    const onlyCandidate = await loadResumeProfileForRanking(fakeAdmin({ candidate: candidateRow() }), UID);
    expect(onlyCandidate).toEqual(profileFromCandidateRow(candidateRow()));
  });

  it("the newer onboarding profile wins when both doors hold a resume", async () => {
    const admin = fakeAdmin({
      candidate: candidateRow({ skills: ["SQL"] }),
      pointer: { storage_path: PATH },
      onboardingProfile: {
        parse_status: "parsed",
        source_storage_path: PATH,
        // Newer than the candidate fixture's confirmed_at (2026-11-20): precedence is freshness, so a cell that means
        // "the onboarding row answers" has to date it newer than the other door, not merely present.
        parsed_at: "2026-12-01T00:00:00Z",
        profile: { ...EMPTY_RESUME_PROFILE, skills: ["COBOL"], jobTitles: ["Mainframe Developer"], preferredRoles: [], yearsOfExperience: 9 },
      },
    });
    const profile = await loadResumeProfileForRanking(admin, UID);
    expect(profile?.skills).toEqual(["COBOL"]);
    expect(profile?.yearsOfExperience).toBe(9);
  });

  it("ignores an unconfirmed candidate row and a resume parsed from an older upload", async () => {
    expect(await loadResumeProfileForRanking(fakeAdmin({ candidate: candidateRow({ confirmed_at: null }) }), UID)).toBeNull();
    const stale = fakeAdmin({
      pointer: { storage_path: `${UID}/onboarding/new.pdf` },
      onboardingProfile: {
        parse_status: "parsed",
        source_storage_path: PATH,
        profile: { ...EMPTY_RESUME_PROFILE, skills: ["COBOL"] },
      },
    });
    expect(await loadResumeProfileForRanking(stale, UID)).toBeNull();
  });

  it("still reaches the Resume-page row when the onboarding tables do not exist", async () => {
    const admin = fakeAdmin({
      candidate: candidateRow(),
      failTables: ["onboarding_resume_profiles", "onboarding_resume_uploads"],
    });
    const profile = await loadResumeProfileForRanking(admin, UID);
    expect(profile?.skills).toEqual(["SQL", "Python", "Tableau"]);
  });
});
