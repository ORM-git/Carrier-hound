import { describe, expect, it } from "vitest";
import { loadResumeProfileForRanking } from "@/lib/onboarding/resumeParse";

// Presence used to be the whole rule: onboarding won whenever it answered. On 24 Dec that let a signup parse four days
// older than a confirmed Resume-page save win - and the older profile carried no job titles, so every card scored zero
// and printed the 35 floor. Precedence is freshness now, and each door still works alone.
const admin = (tables: Record<string, any>) => ({
  from: (table: string) => {
    const b: any = {
      select: () => b,
      eq: () => b,
      maybeSingle: async () => ({ data: tables[table] ?? null, error: null }),
    };
    return b;
  },
});

const onboardingRow = (parsedAt: string | null, skill: string) => ({
  parse_status: "parsed",
  source_storage_path: "resumes/u1.pdf",
  parsed_at: parsedAt,
  profile: { skills: [skill], job_titles: [] },
});
const pointer = { storage_path: "resumes/u1.pdf" };
const candidateRow = (confirmedAt: string, skill: string) => ({
  confirmed_at: confirmedAt,
  skills: [skill],
  headline: "Engineer",
  location: "Bengaluru",
  experience_json: [],
  education_json: [],
});

describe("the newer resume wins, and each door still works alone", () => {
  it("a confirmed save newer than the signup parse wins", async () => {
    const p = await loadResumeProfileForRanking(
      admin({
        onboarding_resume_profiles: onboardingRow("2026-12-20T12:24:42Z", "OLD"),
        onboarding_resume_uploads: pointer,
        candidate_profiles: candidateRow("2026-12-24T05:39:54Z", "NEW"),
      }),
      "u1"
    );
    expect(p?.skills).toEqual(["NEW"]);
  });

  it("a signup parse newer than the confirmed save still wins, which is the path a reader takes at signup", async () => {
    const p = await loadResumeProfileForRanking(
      admin({
        onboarding_resume_profiles: onboardingRow("2026-12-24T05:39:54Z", "OLD"),
        onboarding_resume_uploads: pointer,
        candidate_profiles: candidateRow("2026-12-20T12:24:42Z", "NEW"),
      }),
      "u1"
    );
    expect(p?.skills).toEqual(["OLD"]);
  });

  it("an undated signup parse loses to a dated confirmed save, because unknown is not evidence of newer", async () => {
    const p = await loadResumeProfileForRanking(
      admin({
        onboarding_resume_profiles: onboardingRow(null, "OLD"),
        onboarding_resume_uploads: pointer,
        candidate_profiles: candidateRow("2026-12-20T12:24:42Z", "NEW"),
      }),
      "u1"
    );
    expect(p?.skills).toEqual(["NEW"]);
  });

  // The tie has a defined answer rather than whichever comparison an author happened to write: the two rows are as new
  // as each other, so the signup store - the one Step 2 describes - keeps the answer. A cell rather than a comment,
  // because "equal" is the case a later `>` quietly sends the other way.
  it("on a tie the signup parse keeps the answer, and the cell says so", async () => {
    const same = "2026-12-24T05:39:54Z";
    const p = await loadResumeProfileForRanking(
      admin({
        onboarding_resume_profiles: onboardingRow(same, "OLD"),
        onboarding_resume_uploads: pointer,
        candidate_profiles: candidateRow(same, "NEW"),
      }),
      "u1"
    );
    expect(p?.skills).toEqual(["OLD"]);
  });

  it("onboarding alone still answers", async () => {
    const p = await loadResumeProfileForRanking(
      admin({
        onboarding_resume_profiles: onboardingRow("2026-12-20T12:24:42Z", "OLD"),
        onboarding_resume_uploads: pointer,
      }),
      "u1"
    );
    expect(p?.skills).toEqual(["OLD"]);
  });

  it("a confirmed save alone still answers", async () => {
    const p = await loadResumeProfileForRanking(
      admin({ candidate_profiles: candidateRow("2026-12-24T05:39:54Z", "NEW") }),
      "u1"
    );
    expect(p?.skills).toEqual(["NEW"]);
  });

  it("a signup row whose stored object no longer matches the pointer does not answer at all", async () => {
    const p = await loadResumeProfileForRanking(
      admin({
        onboarding_resume_profiles: onboardingRow("2026-12-24T05:39:54Z", "OLD"),
        onboarding_resume_uploads: { storage_path: "resumes/u1-v2.pdf" },
        candidate_profiles: candidateRow("2026-12-20T12:24:42Z", "NEW"),
      }),
      "u1"
    );
    expect(p?.skills).toEqual(["NEW"]);
  });
});
