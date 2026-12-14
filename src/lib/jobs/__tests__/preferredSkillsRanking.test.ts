import { describe, expect, it } from "vitest";
import {
  PREFERRED_SKILLS_MAX,
  PREFERRED_SKILL_POINTS,
  rankJobsByRecommendation,
  scoreJobRecommendation,
  scorePreferredSkills,
  type OnboardingAnswers,
} from "../recommendations";

/**
 * Owner, 14 Dec (second shape): saved preferred skills are no longer part of the match number. The score is the resume
 * compared against the job on skills, experience, seniority and industry; a saved preference is a filter choice, not
 * evidence about the reader. This file used to assert the opposite (a bounded bonus and a reordering) - it now pins the
 * removal, and keeps the cap's own unit test because the helper still exists for the feed's pool sizing.
 */
const now = Date.parse("2026-11-26T00:00:00Z");
const mk = (id: string, title: string, skills: string[] | undefined, extra: Record<string, unknown> = {}) => ({
  id, title, company: "Acme", location: "Remote", remote: true, remote_scope: "worldwide", job_type: "full-time",
  category: "engineering", country_code: "US", skills, posted_at: "2026-11-25T00:00:00Z", ...extra,
}) as any;

const resume = {
  jobTitles: ["Frontend Engineer"],
  preferredRoles: ["Frontend Engineer"],
  skills: ["React", "TypeScript", "JavaScript"],
  yearsOfExperience: 4,
};
const base: OnboardingAnswers = { roles: ["Frontend Engineer"], experienceLevel: "mid", remotePreference: "remote", categories: ["engineering"], resumeProfile: resume };

describe("preferred skills are out of the number (owner, 14 Dec)", () => {
  const jobs = [
    mk("a", "Frontend Engineer", ["Vue"]),
    mk("b", "Frontend Engineer", ["React", " TypeScript "]),
    mk("c", "Frontend Engineer", ["React Native"]),
    mk("d", "Frontend Engineer", undefined),
  ];

  it("saved preferred skills change neither the score nor the reasons nor the order", () => {
    for (const j of jobs) {
      const s0 = scoreJobRecommendation(j, base, now);
      const s1 = scoreJobRecommendation(j, { ...base, preferredSkills: ["react", "TypeScript"] }, now);
      expect(s1.score).toBe(s0.score);
      expect(s1.reasons).toEqual(s0.reasons);
    }
    const order = (a: OnboardingAnswers) => rankJobsByRecommendation(jobs, a, now).map((j: any) => j.id);
    expect(order({ ...base, preferredSkills: ["react"] })).toEqual(order(base));
  });

  it("the breakdown has no preferred-skills part at all any more", () => {
    const b = scoreJobRecommendation(jobs[1], { ...base, preferredSkills: ["react"] }, now);
    expect(b.breakdown).not.toHaveProperty("preferredSkillsScore");
    expect(Object.keys(b.breakdown).sort()).toEqual(
      ["experienceScore", "industryScore", "recencyScore", "seniorityScore", "skillsScore", "stated"].sort()
    );
  });

  it("the helper the feed still uses keeps its bounded cap", () => {
    const many = Array.from({ length: 20 }, (_, i) => `s${i}`);
    expect(scorePreferredSkills(many, new Set(many.map((s) => s.toLowerCase())))).toBe(PREFERRED_SKILLS_MAX);
    expect(scorePreferredSkills(["React"], new Set(["react"]))).toBe(PREFERRED_SKILL_POINTS);
    expect(scorePreferredSkills(["React Native"], new Set(["react"]))).toBe(0);
  });
});
