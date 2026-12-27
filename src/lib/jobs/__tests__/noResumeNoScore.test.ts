import { describe, expect, it } from "vitest";
import { sharedDisplayBreakdown, sharedDisplayScore, sharedRawScore } from "../displayScore";
import type { OnboardingAnswers } from "../recommendations";

/**
 * Owner, 14 Dec (second shape): the number is the resume compared against the job, so a reader with no parsed resume has no
 * number. This is pinned rather than left to the code path, because the failure mode is a real wrong number and not a blank:
 * the display floor lane restores a curve whose raw 0 maps to 50, so a resume-less reader scoring 0 would be printed as a
 * 50% match - a number that means nothing, on every row.
 */
describe("no parsed resume means no score, never a floored zero", () => {
  const job = { title: "Digital Marketing Executive", category: "marketing", seniority: "mid", description: "SEO and paid ads." };

  it("a reader with preferences but no resume gets no raw score and no display score", () => {
    const answers: OnboardingAnswers = { roles: ["Marketing Executive"], remotePreference: "remote" };
    expect(sharedRawScore(job, answers)).toBeNull();
    expect(sharedDisplayScore(job, answers)).toBeNull();
    expect(sharedDisplayBreakdown(job, answers)).toBeNull();
  });

  it("hands nothing to the display transform, so a floor or curve cannot turn that absence into a number", () => {
    // The floor lane restores a curve whose raw 0 maps to 50. This test does not pin their constant - it pins that our
    // path never reaches it: a resume-less reader has no raw score to transform in the first place.
    const answers: OnboardingAnswers = { roles: ["Marketing Executive"] };
    expect(sharedRawScore(job, answers)).toBeNull();
    expect(sharedDisplayScore(job, answers)).toBeNull();
  });

  it("a reader with a parsed resume does get a number", () => {
    const answers: OnboardingAnswers = {
      resumeProfile: { jobTitles: ["Marketing Executive"], skills: ["SEO", "Google Analytics"], yearsOfExperience: 4 },
    };
    expect(typeof sharedRawScore(job, answers)).toBe("number");
    expect(typeof sharedDisplayScore(job, answers)).toBe("number");
  });

  it("no answers at all is still null", () => {
    expect(sharedRawScore(job, null)).toBeNull();
    expect(sharedDisplayScore(job, null)).toBeNull();
  });
});
