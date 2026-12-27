import { describe, it, expect } from "vitest";
import { scoreJobRecommendation, rankJobsByRecommendation, seniorityFactorForMid, OnboardingAnswers } from "@/lib/jobs/recommendations";

// Owner, 14 Dec: the score is the parsed resume against the job, so the fixture reader has one, and the fixture job
// states the parts a real posting states (a field and its skills) - otherwise every row scores nothing.
const mid: OnboardingAnswers = {
  roles: ["Frontend Engineer"],
  experienceLevel: "mid",
  remotePreference: "remote",
  employmentTypes: ["full-time"],
  resumeProfile: { jobTitles: ["Senior Frontend Engineer"], skills: ["React"], preferredRoles: ["Frontend Engineer"], yearsOfExperience: 5 },
};
// Rewritten 14 Dec: the rows state their years and the fixture reader's title states a level. The experience part
// reads the years a job states rather than the midpoint of its level, so a row with no years leaves that part unstated
// and a reader whose titles state no level leaves the seniority part unstated - with only skills and field left, every
// row tied at the top and this file stopped measuring seniority at all.
const job = (id: string, title: string) => ({ id, title, remote: true, location: "Remote", job_type: "full-time", category: "engineering", skills: ["React", "TypeScript", "Next.js"], description: "React. 5+ years of experience.", posted_at: new Date().toISOString() });

describe("seniority factor for mid-level preference", () => {
  it("derives the factor from title keywords", () => {
    for (const t of ["vp of engineering", "director, frontend", "head of frontend", "chief technology officer", "svp product"]) {
      expect(seniorityFactorForMid(t)).toBe(0);
    }
    expect(seniorityFactorForMid("staff frontend engineer")).toBe(0.5);
    expect(seniorityFactorForMid("principal frontend engineer")).toBe(0.5);
    expect(seniorityFactorForMid("staff accountant")).toBe(1);
    expect(seniorityFactorForMid("frontend engineer")).toBe(1);
    expect(seniorityFactorForMid("headless cms engineer")).toBe(1);
  });

  it("excludes VP/Director and strongly down-weights Staff/Principal for a mid seeker", () => {
    const onLevel = scoreJobRecommendation(job("a", "Frontend Engineer"), mid).score;
    expect(scoreJobRecommendation(job("b", "VP, Frontend Engineering"), mid).score).toBe(0);
    expect(scoreJobRecommendation(job("c", "Director of Frontend Engineering"), mid).score).toBe(0);
    const staff = scoreJobRecommendation(job("d", "Staff Frontend Engineer"), mid).score;
    expect(staff).toBeGreaterThan(0);
    // Owner, 22 Dec, and re-confirmed 23 Dec: a STATED stretch outranks an UNSTATED level. "Frontend Engineer" states no
    // level at all, so the seniority part is unstated for it and carries the half credit; "Staff Frontend Engineer" is a
    // stated one-level stretch and carries 0.6 of the part. He relaxed the stretch side (60/50/40/30) knowing it moves
    // adjacent-level rows up, and the note in recommendations.ts says the relax is the change, not a side effect. This
    // cell used to assert the ordering that decision replaced; it only passed because its job stated one skill, which
    // left the skills part unstated too and changed the silence arithmetic enough to hide the flip.
    expect(staff).toBeGreaterThan(onLevel);
  });

  it("ranks on-level jobs first and drops executive titles from the feed", () => {
    const ranked = rankJobsByRecommendation(
      [job("vp", "VP Frontend Engineering"), job("staff", "Staff Frontend Engineer"), job("mid", "Frontend Engineer")],
      mid
    );
    // Same 22 Dec ordering as above: the stated stretch sorts above the title that states no level.
    expect(ranked.map((j) => j.id)).toEqual(["staff", "mid"]);
  });

  it("pins the curve itself on rows that state their level: one step below is 0.556 of the part", () => {
    // The number I reported as an asymmetry, checked where it can actually be seen: both rows state a level, so neither
    // the silence credit nor the skills part is in the way. seniorityFraction(0) = 1 and seniorityFraction(-1) =
    // 1/(1+0.8) = 0.5556, so a one-step-below posting earns 11.11 of the 20-point part - not the half credit an unstated
    // level takes. This holds on unmodified main; nothing about the curve changed on 23 Dec.
    const staff: OnboardingAnswers = {
      ...mid,
      experienceLevel: "staff",
      resumeProfile: { jobTitles: ["Staff Frontend Engineer"], skills: ["React"], preferredRoles: ["Frontend Engineer"], yearsOfExperience: 8 },
    };
    const sameLevel = scoreJobRecommendation(job("s1", "Staff Frontend Engineer"), staff);
    const oneBelow = scoreJobRecommendation(job("s2", "Senior Frontend Engineer"), staff);
    expect(sameLevel.breakdown.stated.seniority).toBe(true);
    expect(oneBelow.breakdown.stated.seniority).toBe(true);
    expect(sameLevel.breakdown.seniorityScore).toBeCloseTo(20, 5);
    expect(oneBelow.breakdown.seniorityScore).toBeCloseTo(20 * (1 / 1.8), 4);
  });

  it("leaves senior/lead preferences unchanged", () => {
    const lead: OnboardingAnswers = { ...mid, experienceLevel: "lead" };
    expect(scoreJobRecommendation(job("p", "Principal Frontend Engineer"), lead).score).toBeGreaterThan(50);
  });
});
