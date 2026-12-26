import { afterEach, describe, expect, it, vi } from "vitest";

const NOW = Date.UTC(2026, 11, 26);
const answers = {
  resumeProfile: { skills: ["Python", "Docker", "Kubernetes"], yearsOfExperience: 3, jobTitles: ["Software Engineer"], preferredRoles: [] },
  roles: [], locations: [], employmentTypes: [], categories: [],
} as any;
// One of three skills, half of a six-year shortfall, one level above the reader, the reader's own field.
const job = {
  id: "eq", title: "Senior Software Engineer", category: "software", skills: ["Python", "Go", "Rust"],
  description: "6+ years of experience required",
} as any;

const load = async (flag: string) => {
  vi.resetModules();
  vi.stubEnv("NEXT_PUBLIC_EQUAL_WEIGHT_SCORE_ENABLED", flag);
  return { ...(await import("../recommendations")), ...(await import("../displayScore")), ...(await import("../../matcher/scoring")), ...(await import("../equalWeightScore")) };
};
afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); });

describe("the equal-weight score", () => {
  it("is the plain mean of the four parts when the switch is on, and its bars add up to it", async () => {
    const m = await load("true");
    const scored = m.scoreJobRecommendation(job, answers, NOW);
    expect(scored.breakdown.stated).toEqual({ skills: true, experience: true, seniority: true, industry: true });
    const b = scored.breakdown, max = m.SCORE_PART_MAX;
    const mean = (b.skillsScore / max.skills + b.experienceScore / max.experience + b.seniorityScore / max.seniority + b.industryScore / max.industry) / 4;
    expect(scored.score).toBeCloseTo(99 * mean, 6);
    const shares = m.sharedDisplayBreakdown(job, answers, true, NOW)!.shares!;
    expect(Object.values(shares).reduce((n, v) => n + v, 0)).toBe(m.sharedDisplayScore(job, answers, true, NOW));
  });

  it("changes no number and no revision while the switch is off", async () => {
    const m = await load("");
    expect(m.SCORE_PART_WEIGHTS).toEqual({ skills: 0.45, experience: 0.25, seniority: 0.18, industry: 0.12 });
    const off = m.scoreInputRevision(job, true, NOW, answers);
    expect(off.startsWith(`${m.MATCH_SCORE_VERSION}.p.`)).toBe(true);
    const on = (await load("true")).scoreInputRevision(job, true, NOW, answers);
    expect(on).toBe(off.replace(".p.", "e.p."));
  });

  it("writes the why-match line from the parts", async () => {
    const { whyMatchSentence } = await load("true");
    expect(whyMatchSentence({ skills: 60, experience: 100, seniority: null, industry: 0, recency: 0, unstated: { seniority: "job" } }))
      .toBe("You fully match its experience. You partly match its skills (60%). You do not match its field. The job does not state its level.");
    expect(whyMatchSentence({ skills: null, experience: 100, seniority: 100, industry: 100, recency: 0, unstated: { skills: "resume" } }))
      .toBe("You fully match its experience, level and field. Your resume does not state your skills.");
  });
});
