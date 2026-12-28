// Row 431: the completion helper judged the resume from the candidate profile alone, by a rule of its own, so an account
// the feed scores with a resume could read as one with no resume. Each cell reads one account through the feed's own
// loaders and through the helper, and compares the two answers.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadResumeProfileForRankingWithOutcome } from "@/lib/onboarding/resumeParse";
import { calculateProfileCompletion } from "@/lib/resume/completion";
import { fetchOnboardingResumePresence, resumeStateFrom } from "@/lib/resume/presence";
import { clearCandidateProfileMemoryCache, getCandidateProfile } from "@/lib/resume/storage";

vi.mock("@/lib/supabase/client", () => ({ createClient: () => { throw new Error("each read is given its client"); } }));

const FILE = "u-1/onboarding/resume.pdf";
// 28 Dec 2026: the feed's onboarding door now reads the profile and its upload pointer in one embedded read, so this
// stub answers the shape PostgREST returns - the profile row with `onboarding_resume_uploads` attached - when the SELECT
// asks for the embed. A stub that answered only the profile would say "no resume" for a reader who has one.
const clientFor = (tables: Record<string, any>): any => ({
  from: (table: string) => {
    const b: any = {
      select: (cols?: string) => {
        b.__cols = String(cols ?? "");
        return b;
      },
      eq: () => b,
      maybeSingle: async () => {
        const row = tables[table] ?? null;
        if (row && table === "onboarding_resume_profiles" && String(b.__cols ?? "").includes("onboarding_resume_uploads(")) {
          return { data: { ...row, onboarding_resume_uploads: tables.onboarding_resume_uploads ?? null }, error: null };
        }
        return { data: row, error: null };
      },
    };
    return b;
  },
});

async function bothAnswers(tables: Record<string, any>) {
  const client = clientFor(tables);
  const ranked = await loadResumeProfileForRankingWithOutcome(client, "u-1");
  const candidate = await getCandidateProfile("u-1", client);
  const onboardingResume = await fetchOnboardingResumePresence("u-1", client);
  return {
    feedScoresAResume: ranked.profile !== null,
    feedState: resumeStateFrom(Boolean(candidate?.confirmedAt), onboardingResume),
    meter: calculateProfileCompletion({ candidate, onboardingResume, preferences: null, savedJobIds: [] }),
  };
}

beforeEach(() => clearCandidateProfileMemoryCache());

describe("the completion helper and the feed give one answer about the resume", () => {
  it("ticks the resume of an account whose onboarding parse the feed scores, with only contact details in the profile", async () => {
    const { feedScoresAResume, feedState, meter } = await bothAnswers({
      candidate_profiles: { email: "reader@example.invalid", phone: "+91 90000 00000", confirmed_at: null },
      onboarding_resume_uploads: { storage_path: FILE },
      onboarding_resume_profiles: { parse_status: "parsed", source_storage_path: FILE, profile: { jobTitles: ["Backend Engineer"], skills: ["Python"] } },
    });
    expect([feedScoresAResume, feedState]).toEqual([true, "confirmed"]);
    expect(meter.hasResume).toBe(feedScoresAResume);
    expect(meter.completedSteps).toBe(1);
  });

  it("ticks a confirmed profile that holds a headline and nothing else, which the feed scores", async () => {
    const { feedScoresAResume, feedState, meter } = await bothAnswers({
      candidate_profiles: { headline: "Backend Engineer", confirmed_at: "2026-12-26T10:00:00.000Z" },
    });
    expect([feedScoresAResume, feedState]).toEqual([true, "confirmed"]);
    expect(meter.hasResume).toBe(feedScoresAResume);
    expect(meter.completedSteps).toBe(1);
  });

  it("does not tick an account with no resume, or with a file that could not be read", async () => {
    const none = await bothAnswers({});
    const unread = await bothAnswers({
      onboarding_resume_uploads: { storage_path: FILE },
      onboarding_resume_profiles: { parse_status: "failed", source_storage_path: FILE, profile: {} },
    });
    expect([none.feedState, unread.feedState]).toEqual(["none", "unconfirmed"]);
    for (const { feedScoresAResume, meter } of [none, unread]) {
      expect([feedScoresAResume, meter.hasResume, meter.completedSteps, meter.completionPercentage]).toEqual([false, false, 0, 0]);
    }
  });

  it("prints the whole-number share of the ticked steps over three", () => {
    const usable = { hasUpload: true, usable: true, storagePath: FILE };
    const seen = [null, usable].flatMap((onboardingResume) => [[], ["Engineer"]].flatMap((roles) => [[], ["job-1"]].map((savedJobIds) => {
      const m = calculateProfileCompletion({ onboardingResume, preferences: { roles }, savedJobIds });
      const ticks = [m.hasResume, m.hasPreferences, m.hasTracked].filter(Boolean).length;
      expect([m.completedSteps, m.totalSteps, m.completionPercentage]).toEqual([ticks, 3, Math.round((ticks / 3) * 100)]);
      return m.completionPercentage;
    })));
    expect(seen).toEqual([0, 33, 33, 67, 33, 67, 67, 100]);
  });
});
