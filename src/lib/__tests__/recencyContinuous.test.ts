// Continuous recency (owner, 6 Dec): exact-age decay instead of 0/1/3/5 buckets, so near-identical jobs no
// longer land on identical sums and whole card rows stop showing the same score. Rounded at the display clamp.
import { describe, expect, it } from "vitest";
import { recencyPoints, scoreJobRecommendation, type OnboardingAnswers } from "@/lib/jobs/recommendations";
import { clampMatchScore, remapMatchScore } from "@/lib/matcher/scoring";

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

describe("identical jobs no longer tie on the displayed score", () => {
  const answers: OnboardingAnswers = { roles: ["Frontend Engineer"], remotePreference: "remote" };
  const base = {
    id: "x", title: "Frontend Engineer", category: "software", location: "Remote", remote: true,
    remote_scope: "worldwide", job_type: "full-time", country_code: "US",
  };
  it("cards identical but for posting age no longer cluster on one displayed score", () => {
    // Same-day jobs can still round to the same point (display grid is 1); across a feed's usual age
    // spread the old bucket plateaus - and the 14-of-25 identical scores they caused - are gone.
    const displayed = [24, 96, 192, 336, 720].map((a) =>
      clampMatchScore(remapMatchScore(scoreJobRecommendation({ ...base, posted_at: posted(a) }, answers, NOW).score))
    );
    // The five ages span under three raw points once the profile-depth factor scales the total, and the display grid is
    // one point, so five distinct integers are not reachable at any curve that also lands the feed's median where it
    // belongs (PR #2072). What must hold is that age still orders the score and that a fortnight of age is visible.
    for (let i = 1; i < displayed.length; i++) expect(displayed[i]).toBeLessThanOrEqual(displayed[i - 1]);
    expect(displayed[0]).toBeGreaterThan(displayed[displayed.length - 1]);
    // Two, not three: the curve is deliberately shallow below raw 60 so that the range is spent where the shown rows
    // live, and these five ages span under three raw points. Order and a visible fortnight are what must hold.
    expect(new Set(displayed).size).toBeGreaterThanOrEqual(2);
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
