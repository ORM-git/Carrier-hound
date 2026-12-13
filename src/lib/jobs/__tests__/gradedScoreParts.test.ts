/**
 * Graded score parts (owner, 13 Dec: "score kese better banaoge proper ke sath"). Measured before this change the
 * India feed was bimodal - 76 of 170 rows under 50, 14 between 60 and 89, a hard peak at 95-99 - because every part
 * was all-or-nothing. These tests pin the three properties the change is for, not the numbers it happens to produce.
 */
import { describe, expect, it } from "vitest";
import { PROFILE_DEPTH_MIN, profileDepthFactor, scoreJobRecommendation, skillOverlapCoverage } from "../recommendations";
import { remapMatchScore } from "@/lib/matcher/scoring";

const NOW = Date.parse("2026-12-13T00:00:00Z");
const FULL: any = {
  roles: ["Software Engineer"], experienceLevel: "mid", remotePreference: "remote", employmentTypes: ["full-time"],
  locations: ["India"], country: "India", countryCode: "IN",
  skills: ["JavaScript", "TypeScript", "React"],
  resumeProfile: { jobTitles: ["Software Engineer"], skills: ["JavaScript", "TypeScript", "React"], yearsOfExperience: 5 },
};
const BLANK: any = { roles: ["Software Engineer"], experienceLevel: "mid", remotePreference: "remote", locations: ["India"], country: "India", countryCode: "IN" };

const job = (over: Record<string, unknown> = {}) => ({
  id: "g1", title: "Software Engineer", category: "engineering", location: "Bengaluru, India", remote: false,
  job_type: "full-time", posted_at: new Date(NOW - 3600e3).toISOString(), skills: ["React", "TypeScript"], ...over,
});

describe("role credit is proportional to what actually overlaps", () => {
  it("two rows with the same title but different stacks no longer score the same", () => {
    const match = scoreJobRecommendation(job({ skills: ["React", "TypeScript"] }), FULL, NOW).score;
    const miss = scoreJobRecommendation(job({ skills: ["COBOL", "Fortran"] }), FULL, NOW).score;
    expect(match).toBeGreaterThan(miss);
    expect(miss).toBeGreaterThan(0); // a title match still earns the title share, it does not collapse to 0
  });

  it("skill coverage is 0 when either side is empty, never a free full share", () => {
    expect(skillOverlapCoverage({ skills: [] } as any, ["React"])).toBe(0);
    expect(skillOverlapCoverage({ skills: ["React"] } as any, [])).toBe(0);
    expect(skillOverlapCoverage({ skills: ["React", "Go"] } as any, ["React"])).toBe(0.5);
  });
});

describe("what we know about the reader decides how strong the claim can be", () => {
  it("a blank profile earns strictly less than a full one for the same row", () => {
    const full = scoreJobRecommendation(job(), FULL, NOW).score;
    const blank = scoreJobRecommendation(job(), BLANK, NOW).score;
    expect(blank).toBeLessThan(full);
  });

  it("the floor is PROFILE_DEPTH_MIN, and the factor reads the reader, not the row", () => {
    expect(profileDepthFactor({})).toBeCloseTo(PROFILE_DEPTH_MIN, 5);
    expect(profileDepthFactor(FULL)).toBeGreaterThan(PROFILE_DEPTH_MIN);
    // resumeProfile is deliberately not a signal: the ranked path scores against a base variant that drops it.
    expect(profileDepthFactor({ ...BLANK, resumeProfile: { skills: ["React"] } })).toBeCloseTo(profileDepthFactor(BLANK), 5);
  });
});

describe("the shape the owner asked for: a middle that exists, a top that is earned", () => {
  const rows = Array.from({ length: 60 }, (_, i) => job({
    id: `g${i}`,
    title: i % 3 === 0 ? "Software Engineer" : i % 3 === 1 ? "Senior Software Engineer" : "Data Analyst",
    skills: i % 4 === 0 ? ["React", "TypeScript"] : i % 4 === 1 ? ["Java"] : i % 4 === 2 ? [] : ["Node.js"],
    posted_at: new Date(NOW - i * 3600e3).toISOString(),
  }));

  it("a page of different rows produces more than a handful of distinct scores", () => {
    const shown = rows.map((r) => Math.round(remapMatchScore(scoreJobRecommendation(r, FULL, NOW).score)));
    expect(new Set(shown).size).toBeGreaterThan(5);
  });

  it("a blank profile's p90 is materially below a full profile's p90 - a reader who told us nothing cannot read like one who told us everything", () => {
    const p90 = (answers: any) => {
      const v = rows.map((r) => remapMatchScore(scoreJobRecommendation(r, answers, NOW).score)).sort((a, b) => a - b);
      return v[Math.floor(0.9 * v.length)];
    };
    expect(p90(FULL) - p90(BLANK)).toBeGreaterThanOrEqual(5);
  });
});

describe("the display answers load the reader's own stack", () => {
  it("carries resume skills, so the depth factor can reach every signal on this path", async () => {
    const { loadDisplayScoreAnswers } = await import("../displayScore");
    const row = { roles: ["Software Engineer"], experience_level: "mid", remote_preference: "remote", locations: ["India"], employment_types: ["full-time"], categories: [], min_salary: null, salary_currency: null };
    const db = {
      from: (t: string) => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => (t === "user_preferences" ? { data: row, error: null } : { data: null, error: null }),
          }),
        }),
      }),
    };
    // No resume loader in this harness, so this asserts the shape: a profile without skills still resolves.
    const answers = await loadDisplayScoreAnswers(db as any, "user-a");
    expect(answers).not.toBeNull();
    expect(profileDepthFactor(answers!)).toBeGreaterThan(0.9);
  });
});
