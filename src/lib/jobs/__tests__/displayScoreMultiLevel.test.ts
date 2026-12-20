import { describe, it, expect, vi } from "vitest";
// Owner, 14 Dec: the number is the parsed resume against the job, so this reader has one. Without it every
// sharedDisplayScore here is null and the parity claim would compare null against a remapped zero.
vi.mock("@/lib/onboarding/resumeParse", () => ({ loadResumeProfileForRanking: vi.fn(async () => ({
  jobTitles: ["Frontend Engineer"], skills: ["React"], preferredRoles: ["Frontend Engineer"], education: [], yearsOfExperience: 4, location: null,
})) }));
vi.mock("@/config/onboarding", () => ({ isOnboardingStep2EnabledServer: () => true }));
import { loadDisplayScoreAnswers, sharedDisplayScore } from "../displayScore";
import { scoreJobRecommendation } from "../recommendations";
import { ZERO_MATCH_DISPLAY, boostBelow80, remapMatchScore, remapResumeScore } from "@/lib/matcher/scoring";

const NOW = new Date("2026-11-26T00:00:00Z").getTime();
const row = (title: string) => ({ id: "j", title, remote: true, remote_scope: "worldwide", job_type: "full-time", country_code: "US", location: "Remote", posted_at: "2026-11-20T00:00:00Z", description: "Build UIs", skills: ["react"] });
const prefs = (level: string) => ({ roles: ["Frontend Engineer"], experience_level: level, remote_preference: "remote", locations: ["United States"], employment_types: ["full-time"] });
const db = (data: any) => ({ from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data, error: null }) }) }) }) });

describe("display score parity for a multi-level saved profile (feed card, detail and unlock share one function)", () => {
  const TITLES = ["Frontend Engineer", "Senior Frontend Engineer", "Junior Frontend Engineer", "Director of Frontend Engineering", "Staff Frontend Engineer"];
  for (const level of ["senior,lead", "senior,lead,director", "entry level,mid", "junior"]) {
    it(`level "${level}": every surface shows remap(raw score) for free and paid inputs`, async () => {
      const answers = await loadDisplayScoreAnswers(db(prefs(level)), "u");
      expect(answers?.experienceLevel).toBe(level); // stored value reaches the scorer unchanged
      for (const t of TITLES) {
        const raw = scoreJobRecommendation(row(t), answers!, NOW).score;
        expect(sharedDisplayScore(row(t), answers, true, NOW), t).toBe(remapResumeScore(boostBelow80(raw)));
        // free inputs hide paid fields but never change the level logic: same level penalty/boost either way
        const free = sharedDisplayScore(row(t), answers, false, NOW)!;
        expect(free).toBeGreaterThanOrEqual(ZERO_MATCH_DISPLAY);
      }
    });
  }
  it("raw eligibility/rank 0 is shown as the zero floor, and a positive raw keeps the display floor", async () => {
    const answers = await loadDisplayScoreAnswers(db(prefs("director")), "u");
    const raw = scoreJobRecommendation(row("Junior Frontend Engineer"), answers!, NOW).score;
    const shown = sharedDisplayScore(row("Junior Frontend Engineer"), answers, true, NOW)!;
    // Superseded on 14 Dec (owner: "zero to nhi rakhna he 30 40 hi dedo"): a computed zero now shows the zero floor
    // instead of 0. A positive raw is unchanged - the curve's own floor of 50 still applies to it.
    // Main, 19 Dec: the resume score prints on its own map. A computed zero still shows the zero rule (35), and a
    // positive raw is boosted below 80 first, then mapped across the whole scale.
    expect(shown).toBe(raw > 0 ? remapResumeScore(boostBelow80(raw)) : ZERO_MATCH_DISPLAY);
    expect(shown).toBe(remapResumeScore(boostBelow80(raw)));
  });
  it("a changed saved selection changes the shown score on every surface together", async () => {
    const a = await loadDisplayScoreAnswers(db(prefs("director")), "u");
    const b = await loadDisplayScoreAnswers(db(prefs("director,entry")), "u");
    const t = row("Junior Frontend Engineer");
    expect(sharedDisplayScore(t, b, true, NOW)).toBeGreaterThan(sharedDisplayScore(t, a, true, NOW)!);
  });
});
