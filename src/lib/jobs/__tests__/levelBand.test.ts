import { describe, it, expect } from "vitest";
import { LEVEL_BAND, SCORE_PART_MAX, levelBandFraction, scoreJobRecommendation } from "../recommendations";
import { MATCH_SCORE_VERSION } from "@/lib/matcher/scoring";

// Owner, 15 Dec: "Seniority aur Experience bhi 10 se 20 percent ke beech" - a low base band for the two level-shaped
// parts, so a level match cannot carry the number and a Senior posting stops propping up a fresher's feed. Skills and
// industry keep the top of the number.
const seniorReader = { roles: ["Frontend Engineer"], resumeProfile: { jobTitles: ["Senior Frontend Engineer"], skills: ["React", "TypeScript"], yearsOfExperience: 4 } } as any;
const row = (over: Record<string, unknown> = {}) => ({
  title: "Senior Frontend Engineer", remote: true, remote_scope: "worldwide", job_type: "full-time", country_code: "IN",
  location: "Bengaluru, India", category: "engineering", description: "React TypeScript", skills: ["React", "TypeScript"],
  posted_at: "2026-12-10", ...over,
} as any);
const senPct = (r: any) => (r.breakdown.seniorityScore / SCORE_PART_MAX.seniority) * 100;
const expPct = (r: any) => (r.breakdown.experienceScore / SCORE_PART_MAX.experience) * 100;

describe("the level band: floor, ceiling, and the fall between them", () => {
  it("pins the ceiling at the reader's own level, the owner's 15 at two levels up, and the floor", () => {
    expect(levelBandFraction(0)).toBe(LEVEL_BAND.ceiling);
    expect(levelBandFraction(-2)).toBe(LEVEL_BAND.ceiling); // a posting below the reader is never above the ceiling
    expect(levelBandFraction(2)).toBeCloseTo(0.15, 10);     // his example: Senior-titled posting, fresher's feed
    expect(levelBandFraction(4)).toBe(LEVEL_BAND.floor);
    expect(levelBandFraction(9)).toBe(LEVEL_BAND.floor);    // clamped, never below the floor
  });

  it("never rises as the posting climbs above the reader", () => {
    let previous = Infinity;
    for (let gap = -3; gap <= 8; gap++) {
      const f = levelBandFraction(gap);
      expect(f).toBeLessThanOrEqual(previous);
      expect(f).toBeGreaterThanOrEqual(LEVEL_BAND.floor);
      expect(f).toBeLessThanOrEqual(LEVEL_BAND.ceiling);
      previous = f;
    }
  });

  it("keeps the seniority tile inside the band in the real scorer", () => {
    const same = scoreJobRecommendation(row(), seniorReader);
    expect(senPct(same)).toBeCloseTo(20, 6);
    const stretch = scoreJobRecommendation(row({ title: "Principal Frontend Engineer" }), seniorReader);
    expect(senPct(stretch)).toBeCloseTo(17.5, 6);
    const juniorReader = { roles: ["Frontend Engineer"], resumeProfile: { jobTitles: ["Junior Frontend Engineer"], skills: ["React", "TypeScript"], yearsOfExperience: 1 } } as any;
    const far = scoreJobRecommendation(row({ title: "Director of Engineering" }), juniorReader);
    expect(senPct(far)).toBeCloseTo(LEVEL_BAND.floor * 100, 6);
  });

  it("a posting that lists no years reads the floor of the band and says where the number came from", () => {
    const r = scoreJobRecommendation(row({ experience: null }), seniorReader);
    expect(r.breakdown.stated.experience).toBe(true);
    expect(expPct(r)).toBe(LEVEL_BAND.floor * 100);
    expect(r.reasons).toContain("This posting lists no years of experience");
  });

  it("a posting that lists years is still scored on the shortfall, not on the band", () => {
    const met = scoreJobRecommendation(row({ experience: "4 years" }), seniorReader);
    expect(expPct(met)).toBe(100);
    const short = scoreJobRecommendation(row({ experience: "7 years" }), seniorReader);
    expect(expPct(short)).toBeLessThan(100);
    expect(expPct(short)).toBeGreaterThan(LEVEL_BAND.floor * 100);
  });

  it("the silent-years floor is credited only when another part of the same row is above its own floor", () => {
    // Fit elsewhere: skills overlap, so the posting's silence on years is not held against the reader.
    const withFit = scoreJobRecommendation(row({ title: "Senior Frontend Engineer", experience: null }), seniorReader);
    expect(expPct(withFit)).toBeCloseTo(LEVEL_BAND.floor * 100, 6);
    // No fit anywhere: a warehouse job that lists no years must not pick up points for saying nothing.
    const nothing = scoreJobRecommendation(row({ title: "Warehouse Operative", category: "logistics", skills: [], description: "Forklift" }), seniorReader);
    expect(nothing.breakdown.experienceScore).toBe(0);
    expect(nothing.score).toBe(0);
    // Seniority resting on its own floor is not fit either: the boundary is each part's floor, not zero.
    const floorOnly = scoreJobRecommendation(
      row({ title: "Director of Engineering", experience: null, skills: [], description: "Executive leadership" }),
      { roles: ["Frontend Engineer"], resumeProfile: { jobTitles: ["Junior Frontend Engineer"], skills: ["React"], yearsOfExperience: 1 } } as any
    );
    const otherFitAboveFloor = floorOnly.breakdown.skillsScore > 0 || floorOnly.breakdown.industryScore > 0;
    if (!otherFitAboveFloor) expect(floorOnly.breakdown.experienceScore).toBe(0);
  });

  it("the composition changed, so the score version moved with it", () => {
    expect(MATCH_SCORE_VERSION).toBe(13);
  });
});
