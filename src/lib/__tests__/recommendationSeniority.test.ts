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
    // Owner, 14 Dec: the saved level no longer damps the number - the four parts are the whole of it - so the claim is
    // the plain one: a Staff title earns less than the on-level row for the same reader, because the Seniority part
    // reads it as one step above a senior-titled resume. It is admitted, not scaled down.
    expect(staff).toBeLessThan(onLevel);
  });

  it("ranks on-level jobs first and drops executive titles from the feed", () => {
    const ranked = rankJobsByRecommendation(
      [job("vp", "VP Frontend Engineering"), job("staff", "Staff Frontend Engineer"), job("mid", "Frontend Engineer")],
      mid
    );
    expect(ranked.map((j) => j.id)).toEqual(["mid", "staff"]);
  });

  it("leaves senior/lead preferences unchanged", () => {
    const lead: OnboardingAnswers = { ...mid, experienceLevel: "lead" };
    expect(scoreJobRecommendation(job("p", "Principal Frontend Engineer"), lead).score).toBeGreaterThan(50);
  });
});
