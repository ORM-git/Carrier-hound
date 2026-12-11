import { describe, it, expect } from "vitest";
import {
  scoreJobRecommendation,
  rankJobsByRecommendation,
  seniorityFactorForMid,
  EXEC_TITLE_FACTOR,
  SENIORITY_STRETCH_PENALTY,
  experienceLevelPoints,
  experienceSkillsPoints,
  OnboardingAnswers,
} from "@/lib/jobs/recommendations";

const mid: OnboardingAnswers = {
  roles: ["Frontend Engineer"],
  experienceLevel: "mid",
  remotePreference: "remote",
  employmentTypes: ["full-time"],
};
const job = (id: string, title: string) => ({ id, title, remote: true, location: "Remote", job_type: "full-time", posted_at: new Date().toISOString() });

describe("seniority factor for mid-level preference", () => {
  it("derives the factor from title keywords", () => {
    // Owner, 11 Dec: an executive title is a strong down-weight, not an exclusion.
    for (const t of ["vp of engineering", "director, frontend", "head of frontend", "chief technology officer", "svp product"]) {
      expect(seniorityFactorForMid(t)).toBe(EXEC_TITLE_FACTOR);
    }
    expect(EXEC_TITLE_FACTOR).toBeGreaterThan(0);
    expect(seniorityFactorForMid("staff frontend engineer")).toBe(0.5);
    expect(seniorityFactorForMid("principal frontend engineer")).toBe(0.5);
    expect(seniorityFactorForMid("staff accountant")).toBe(1);
    expect(seniorityFactorForMid("frontend engineer")).toBe(1);
    expect(seniorityFactorForMid("headless cms engineer")).toBe(1);
  });

  it("keeps VP/Director rows in the feed, ranked below an in-level job", () => {
    const onLevel = scoreJobRecommendation(job("a", "Frontend Engineer"), mid).score;
    const vp = scoreJobRecommendation(job("b", "VP, Frontend Engineering"), mid).score;
    const director = scoreJobRecommendation(job("c", "Director of Frontend Engineering"), mid).score;
    expect(vp).toBeGreaterThan(0);
    expect(director).toBeGreaterThan(0);
    expect(vp).toBeLessThan(onLevel);
    expect(director).toBeLessThan(onLevel);
    const staff = scoreJobRecommendation(job("d", "Staff Frontend Engineer"), mid).score;
    expect(staff).toBeGreaterThan(0);
    expect(staff).toBeLessThanOrEqual(onLevel / 2);
  });

  it("ranks on-level jobs first but no longer drops executive titles", () => {
    const ranked = rankJobsByRecommendation(
      [job("vp", "VP Frontend Engineering"), job("staff", "Staff Frontend Engineer"), job("mid", "Frontend Engineer")],
      mid
    );
    expect(ranked.map((j) => j.id)).toEqual(["mid", "staff", "vp"]);
  });

  it("leaves senior/lead preferences unchanged", () => {
    const lead: OnboardingAnswers = { ...mid, experienceLevel: "lead" };
    expect(scoreJobRecommendation(job("p", "Principal Frontend Engineer"), lead).score).toBeGreaterThan(50);
  });
});

describe("experience component = level + skills", () => {
  it("splits the old lookup into a 0-12 level part and a 0-8 skills part", () => {
    const flags = { isJuniorOrEntry: false, isSenior: false, isLeadOrPrincipal: false, isDirector: false };
    expect(experienceLevelPoints("mid", flags)).toBe(12);
    expect(experienceLevelPoints("", flags)).toBe(0);
    expect(experienceLevelPoints("mid", { ...flags, isSenior: true })).toBe(5);
    // With no skill evidence the level part keeps its full 0-20 shape, so nothing is scored lower than before.
    expect(experienceLevelPoints("mid", flags, 20)).toBe(20);
  });

  it("gives a strong skills overlap its own points even when the level is a stretch", () => {
    const jobWithSkills = { ...job("s", "Frontend Engineer"), skills: ["react", "typescript", "node.js"] };
    const answers: OnboardingAnswers = {
      ...mid,
      resumeProfile: { skills: ["React.js", "TypeScript", "Node"], jobTitles: ["Frontend Engineer"], preferredRoles: [] },
    };
    const stretch: OnboardingAnswers = { ...answers, experienceLevel: "entry" };
    const scored = scoreJobRecommendation({ ...jobWithSkills, title: "Senior Frontend Engineer" }, stretch);
    expect(scored.breakdown.experienceSkillsScore).toBe(8);
    expect(scored.breakdown.experienceLevelScore).toBe(0);
    expect(scored.score).toBeGreaterThan(0);
  });

  it("never scores the component below the level part alone (the construction that makes a drop impossible)", () => {
    const flags = { isJuniorOrEntry: false, isSenior: false, isLeadOrPrincipal: false, isDirector: false };
    for (const level of ["entry", "intern", "mid", "senior", "lead", "director"]) {
      for (const skills of [[], ["React"], ["React", "TypeScript"]]) {
        const answers: OnboardingAnswers = {
          ...mid,
          experienceLevel: level,
          resumeProfile: { skills, jobTitles: [], preferredRoles: [] },
        };
        const jobWithSkills = { ...job("m", "Frontend Engineer"), skills: ["React", "TypeScript", "Node.js"] };
        const scored = scoreJobRecommendation(jobWithSkills as any, answers);
        // The comparison is against the OLD component computed independently: the pure level helper called at its
        // full 0-20 shape. It must NOT read scored.breakdown.experienceLevelScore, which is the same variable the
        // component is built from - that version is tautological and stays green even with the bug reintroduced.
        expect(scored.breakdown.experienceScore).toBeGreaterThanOrEqual(experienceLevelPoints(level, flags, 20));
        expect(experienceLevelPoints(level, flags, 20)).toBeGreaterThanOrEqual(experienceLevelPoints(level, flags));
      }
    }
  });

  it("scores no skills part when the row lists none (the Free masked-row case)", () => {
    const answers: OnboardingAnswers = { ...mid, resumeProfile: { skills: ["react"], jobTitles: [], preferredRoles: [] } };
    const prepared: any = { answers };
    expect(experienceSkillsPoints({ id: "x", title: "Frontend Engineer" } as any, prepared)).toBe(0);
  });
});
