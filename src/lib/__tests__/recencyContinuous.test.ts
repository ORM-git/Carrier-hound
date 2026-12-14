// Continuous recency (owner, 6 Dec): exact-age decay instead of 0/1/3/5 buckets, so near-identical jobs no
// longer land on identical sums and whole card rows stop showing the same score. Rounded at the display clamp.
import { describe, expect, it } from "vitest";
import { rankJobsByRecommendation, recencyPoints, scoreJobRecommendation, type OnboardingAnswers } from "@/lib/jobs/recommendations";
import { clampMatchScore } from "@/lib/matcher/scoring";

const H = 3600e3;
const NOW = Date.parse("2026-12-06T00:00:00Z");
const posted = (ageHours: number) => new Date(NOW - ageHours * H).toISOString();

describe("recencyPoints is continuous in the exact age", () => {
  it("decays smoothly with no plateaus: every age gets its own points", () => {
    const ages = [0, 1, 6, 24, 25, 72, 96, 168, 336, 720];
    const points = ages.map((a) => recencyPoints({ posted_at: posted(a) }, NOW));
    for (let i = 1; i < points.length; i++) expect(points[i]).toBeLessThan(points[i - 1]);
    expect(points[0]).toBe(5);
  });

  it("keeps the old bucket magnitudes at the anchors (5 fresh, ~2.5 at a week, ~1.1 at two weeks, ~0.3 at a month)", () => {
    expect(recencyPoints({ posted_at: posted(24) }, NOW)).toBeCloseTo(4.53, 2);
    expect(recencyPoints({ posted_at: posted(168) }, NOW)).toBeCloseTo(2.5, 2);
    expect(recencyPoints({ posted_at: posted(336) }, NOW)).toBeCloseTo(1.25, 2);
    expect(recencyPoints({ posted_at: posted(720) }, NOW)).toBeCloseTo(0.26, 2);
  });

  it("missing, invalid or future dates score 0 / clamp at fresh", () => {
    expect(recencyPoints({}, NOW)).toBe(0);
    expect(recencyPoints({ posted_at: "not-a-date" }, NOW)).toBe(0);
    expect(recencyPoints({ posted_at: posted(-2) }, NOW)).toBe(5);
  });
});

describe("identical jobs tie on the number, and recency decides their order", () => {
  // Owner, 14 Dec: recency is out of the number - it is the tie-break inside equal scores. Two jobs identical but for
  // their posting age therefore print the same number, and the newer one comes first in the list.
  const answers: OnboardingAnswers = {
    roles: ["Frontend Engineer"], remotePreference: "remote",
    resumeProfile: { jobTitles: ["Frontend Engineer"], skills: ["React"], preferredRoles: ["Frontend Engineer"], yearsOfExperience: 5 },
  };
  const base = {
    id: "x", title: "Frontend Engineer", category: "software", location: "Remote", remote: true,
    remote_scope: "worldwide", job_type: "full-time", country_code: "US",
  };
  it("cards identical but for posting age print one number, and the ranker orders them newest first", () => {
    const ages = [24, 96, 192, 336, 720];
    const jobs = ages.map((a) => ({ ...base, id: `a${a}`, category: "engineering", skills: ["React"], posted_at: posted(a) }));
    const displayed = jobs.map((j) => clampMatchScore(scoreJobRecommendation(j, answers, NOW).score));
    expect(new Set(displayed).size).toBe(1);
    const ranked = rankJobsByRecommendation(jobs, answers, NOW);
    expect(ranked.map((j) => j.id)).toEqual(["a24", "a96", "a192", "a336", "a720"]);
  });
});

describe("Free masking is unchanged", () => {
  const answers: OnboardingAnswers = { roles: ["Frontend Engineer"], remotePreference: "remote" };
  it("description, skills, salary and currency never move the score on a masked (Free) row", () => {
    const masked = {
      id: "m", title: "Frontend Engineer", category: "software", location: "Remote", remote: true,
      remote_scope: "worldwide", job_type: "full-time", country_code: "US", posted_at: posted(48),
      description: undefined, skills: undefined, salary_text: undefined,
      salary_min: undefined, salary_max: undefined, currency: undefined,
    };
    const richButMaskedEquivalent = { ...masked, description: "React wizard wanted", skills: ["React"], salary_min: 100000, salary_max: 200000, currency: "USD" };
    const a = scoreJobRecommendation(masked, answers, NOW);
    const b = scoreJobRecommendation(richButMaskedEquivalent, answers, NOW);
    // salary fields only disqualify (hard filter) - with no minSalary preference they add nothing;
    // skills only score via a parsed resume or preferred skills, which Free masking never supplies here.
    expect(a.score).toBe(b.score);
    expect(a.breakdown.recencyScore).toBe(b.breakdown.recencyScore);
  });
});
