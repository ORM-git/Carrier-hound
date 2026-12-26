/**
 * #3659: a resume read that fails and a reader with no resume used to come back as the same answer.
 *
 * Both doors answered `null` for "no resume", "the read errored" and "the table is missing", so a caller could not tell
 * a reader whose profile did not arrive from a reader who has nothing to score - and the surface that did not retry
 * answered "not computed" as if it were a fact about the reader.
 *
 * These cells are the outcome the doors now return: `failed` only when nothing was found AND a door errored.
 */
import { describe, expect, it } from "vitest";
import { loadResumeProfileForRankingWithOutcome } from "@/lib/onboarding/resumeParse";

type Answer = { data: any; error: any };

/** A supabase stand-in: each table answers, errors, or throws. */
function db(answers: Record<string, Answer | (() => never)>) {
  return {
    from(table: string) {
      const answer = answers[table];
      const settle = () => {
        if (typeof answer === "function") return answer();
        return answer ?? { data: null, error: null };
      };
      const builder: any = {
        select: () => builder,
        eq: () => builder,
        maybeSingle: async () => settle(),
      };
      return builder;
    },
  };
}

const confirmedCandidate = {
  data: {
    skills: ["TypeScript", "React"],
    headline: "Senior frontend engineer",
    location: "Bengaluru",
    experience_json: [],
    education_json: [],
    confirmed_at: "2026-12-20T00:00:00Z",
  },
  error: null,
};

describe("loadResumeProfileForRankingWithOutcome", () => {
  it("reports no failure when both doors simply have no row", async () => {
    const out = await loadResumeProfileForRankingWithOutcome(
      db({
        onboarding_resume_profiles: { data: null, error: null },
        onboarding_resume_uploads: { data: null, error: null },
        candidate_profiles: { data: null, error: null },
      }),
      "user-1",
    );
    expect(out).toEqual({ profile: null, failed: false });
  });

  it("marks a failed read when the onboarding door errors and nothing else answers", async () => {
    const out = await loadResumeProfileForRankingWithOutcome(
      db({
        onboarding_resume_profiles: { data: null, error: { message: "connection reset" } },
        onboarding_resume_uploads: { data: null, error: null },
        candidate_profiles: { data: null, error: null },
      }),
      "user-1",
    );
    expect(out).toEqual({ profile: null, failed: true });
  });

  it("answers with the profile and no failure when one door errored but the other found a resume", async () => {
    const out = await loadResumeProfileForRankingWithOutcome(
      db({
        onboarding_resume_profiles: { data: null, error: { message: "connection reset" } },
        onboarding_resume_uploads: { data: null, error: null },
        candidate_profiles: confirmedCandidate,
      }),
      "user-1",
    );
    expect(out.failed).toBe(false);
    expect(out.profile).not.toBeNull();
  });

  it("marks a failed read when a door throws", async () => {
    const out = await loadResumeProfileForRankingWithOutcome(
      db({
        onboarding_resume_profiles: { data: null, error: null },
        onboarding_resume_uploads: { data: null, error: null },
        candidate_profiles: () => {
          throw new Error("boom");
        },
      }),
      "user-1",
    );
    expect(out).toEqual({ profile: null, failed: true });
  });
});
