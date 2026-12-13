import { describe, expect, it } from "vitest";
import {
  experienceLevelFromResumeYears,
  RESUME_EXPERIENCE_BANDS,
  scoreJobRecommendation,
  type JobScoringCandidate,
  type OnboardingAnswers,
} from "../recommendations";

const NOW = new Date("2026-12-11T07:00:00Z").getTime();

/** A real-shaped senior listing: the resume's years are the only thing that changes between cases. */
const SENIOR_JOB: JobScoringCandidate = {
  id: "fixture-senior-role",
  title: "Senior Software Engineer",
  company: "Verified Employer",
  category: "software",
  location: "Bengaluru, India",
  country: "India",
  country_code: "IN",
  remote: false,
  remote_scope: "onsite",
  job_type: "full-time",
  skills: ["TypeScript", "Node.js"],
  posted_at: "2026-12-10T07:00:00Z",
};

/** Onboarding answers with NO experience level: what every new account has, because Step 1 never asks. */
const ANSWERS_WITHOUT_LEVEL: OnboardingAnswers = {
  roles: ["Software Engineer"],
  employmentTypes: ["full-time"],
  locations: ["India"],
  country: "India",
  countryCode: "IN",
  remotePreference: "any",
};

describe("experienceLevelFromResumeYears", () => {
  it("maps years to the bands the scorer understands", () => {
    expect(RESUME_EXPERIENCE_BANDS).toEqual({ entryBelowYears: 1, midBelowYears: 6 });
    expect(experienceLevelFromResumeYears(0)).toBe("entry");
    expect(experienceLevelFromResumeYears(0.9)).toBe("entry");
    expect(experienceLevelFromResumeYears(1)).toBe("mid");
    expect(experienceLevelFromResumeYears(5.9)).toBe("mid");
    expect(experienceLevelFromResumeYears(6)).toBe("senior");
    expect(experienceLevelFromResumeYears(23)).toBe("senior");
  });

  it("returns null when there is nothing to read (unparsed, missing, or nonsense)", () => {
    expect(experienceLevelFromResumeYears(null)).toBeNull();
    expect(experienceLevelFromResumeYears(undefined)).toBeNull();
    expect(experienceLevelFromResumeYears(Number.NaN)).toBeNull();
    expect(experienceLevelFromResumeYears(-3)).toBeNull();
  });

  it("never infers lead or director from years alone", () => {
    const levels = [0, 1, 3, 6, 10, 25].map(experienceLevelFromResumeYears);
    expect(levels).not.toContain("lead");
    expect(levels).not.toContain("director");
  });
});

describe("the parsed resume changes the score, not just the stored profile", () => {
  it("fills the experience term for an account whose onboarding never set a level", () => {
    const withoutResume = scoreJobRecommendation(SENIOR_JOB, ANSWERS_WITHOUT_LEVEL, NOW);
    const withResume = scoreJobRecommendation(
      SENIOR_JOB,
      { ...ANSWERS_WITHOUT_LEVEL, resumeProfile: { yearsOfExperience: 7 } },
      NOW
    );

    // Every account without a stated level scored 0 of the 20 experience points, whatever its resume said.
    expect(withoutResume.breakdown.experienceScore).toBe(0);
    expect(withResume.breakdown.experienceScore).toBe(20);
    expect(withResume.score).toBeGreaterThan(withoutResume.score);
  });

  it("a stated experience level always wins over the resume", () => {
    const statedEntry = scoreJobRecommendation(
      SENIOR_JOB,
      { ...ANSWERS_WITHOUT_LEVEL, experienceLevel: "entry", resumeProfile: { yearsOfExperience: 12 } },
      NOW
    );
    // Entry on a senior listing is a mismatch: 0 points, exactly as before this change.
    expect(statedEntry.breakdown.experienceScore).toBe(0);
  });

  it("an inferred level never hides a job: only a stated level uses the seniority hard filters", () => {
    const GRADUATE_JOB: JobScoringCandidate = { ...SENIOR_JOB, id: "fixture-graduate-role", title: "Graduate Software Engineer" };
    const inferred = scoreJobRecommendation(
      GRADUATE_JOB,
      { ...ANSWERS_WITHOUT_LEVEL, resumeProfile: { yearsOfExperience: 12 } },
      NOW
    );
    const stated = scoreJobRecommendation(GRADUATE_JOB, { ...ANSWERS_WITHOUT_LEVEL, experienceLevel: "senior" }, NOW);

    expect(stated.score).toBe(0);
    expect(stated.reasons.join(" ")).toMatch(/Seniority mismatch/);
    expect(inferred.score).toBeGreaterThan(0);
    expect(inferred.reasons.join(" ")).not.toMatch(/Seniority mismatch/);
  });

  it("an inferred mid level does not zero executive titles (the stated-mid seniority factor is left alone)", () => {
    const VP_JOB: JobScoringCandidate = { ...SENIOR_JOB, id: "fixture-vp-role", title: "VP of Engineering" };
    const inferred = scoreJobRecommendation(VP_JOB, { ...ANSWERS_WITHOUT_LEVEL, resumeProfile: { yearsOfExperience: 4 } }, NOW);
    const stated = scoreJobRecommendation(VP_JOB, { ...ANSWERS_WITHOUT_LEVEL, experienceLevel: "mid" }, NOW);

    expect(stated.score).toBe(0);
    expect(inferred.score).toBeGreaterThan(0);
  });

  it("a resume with no readable years changes nothing in the experience term", () => {
    const withoutResume = scoreJobRecommendation(SENIOR_JOB, ANSWERS_WITHOUT_LEVEL, NOW);
    const unreadable = scoreJobRecommendation(
      SENIOR_JOB,
      { ...ANSWERS_WITHOUT_LEVEL, resumeProfile: { yearsOfExperience: null, skills: [] } },
      NOW
    );
    expect(unreadable.breakdown.experienceScore).toBe(0);
    expect(unreadable.score).toBe(withoutResume.score);
  });
});
