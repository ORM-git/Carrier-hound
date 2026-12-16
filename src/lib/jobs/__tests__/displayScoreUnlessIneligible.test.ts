import { beforeEach, describe, expect, it, vi } from "vitest";

// The contract under test is the gate, not the scorer's arithmetic: the scorer is stubbed so both directions are
// exercised deterministically, and so a change to the weights can never make this test pass for the wrong reason.
const scoreJobRecommendation = vi.fn();
const hasResumeSignals = vi.fn();

vi.mock("@/lib/jobs/recommendations", () => ({
  scoreJobRecommendation: (...args: unknown[]) => scoreJobRecommendation(...args),
  hasResumeSignals: (...args: unknown[]) => hasResumeSignals(...args),
  unstatedSidesFor: () => undefined,
}));

vi.mock("@/lib/countries", () => ({ normalizeUserCountries: () => ({ names: [], codes: [] }) }));
vi.mock("@/config/onboarding", () => ({ isOnboardingStep2EnabledServer: () => true }));
vi.mock("@/lib/onboarding/resumeParse", () => ({ loadResumeProfileForRanking: async () => null }));
vi.mock("@/lib/jobs/skillKey", () => ({ normalizeSkillList: (v: unknown) => (Array.isArray(v) ? v : []) }));
vi.mock("@/lib/preferences/feedConstraints", () => ({ savedFeedConstraintsEnforcedFor: () => false }));

import { sharedDisplayScore, sharedDisplayScoreUnlessIneligible } from "@/lib/jobs/displayScore";

const answers = { roles: [], resumeProfile: { skills: ["python"], jobTitles: [], preferredRoles: [] } } as never;

describe("a degraded page does not print a rejection as a match", () => {
  beforeEach(() => {
    scoreJobRecommendation.mockReset();
    hasResumeSignals.mockReset();
    hasResumeSignals.mockReturnValue(true);
  });

  it("prints nothing for a row the scorer rejected as ineligible", () => {
    scoreJobRecommendation.mockReturnValue({ ineligible: true, score: 0, job: {}, breakdown: {}, reasons: [] });

    expect(sharedDisplayScoreUnlessIneligible({ id: "a" }, answers, true, 1)).toBeNull();
    // ...and the same row on the old path is exactly the 35 this exists to stop.
    expect(sharedDisplayScore({ id: "a" }, answers, true, 1)).toBe(35);
  });

  it("still prints a real number for a row the scorer did score, on the same page", () => {
    scoreJobRecommendation.mockReturnValue({ ineligible: false, score: 60, job: {}, breakdown: {}, reasons: [] });

    const scored = sharedDisplayScoreUnlessIneligible({ id: "b" }, answers, true, 1);
    expect(typeof scored).toBe("number");
    expect(scored).not.toBeNull();
    expect(scored).toBe(sharedDisplayScore({ id: "b" }, answers, true, 1));
  });

  it("prints nothing without a resume profile, exactly as the ranked path does", () => {
    hasResumeSignals.mockReturnValue(false);
    scoreJobRecommendation.mockReturnValue({ ineligible: false, score: 60, job: {}, breakdown: {}, reasons: [] });

    expect(sharedDisplayScoreUnlessIneligible({ id: "c" }, answers, true, 1)).toBeNull();
  });

  it("prints nothing without answers at all", () => {
    expect(sharedDisplayScoreUnlessIneligible({ id: "d" }, null, true, 1)).toBeNull();
  });
});
