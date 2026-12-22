// The seniority scale (owner, 22 Dec 2026, option 2 of the two put to him on 15 Dec).
//
// He was shown two shapes for the Seniority tile: his own "10-20% base", and a 0-100 scale where a level match is 100
// and two levels above is 50. He picked the second ("2 kardo"), because under the first a Director posting and a Senior
// match scored the same - a level mismatch worth about half a point of the printed number.
//
// These cells pin the scale itself and the ranking it exists to produce, on one fixture where all four parts are stated
// so the movement is attributable to the level and nothing else.
import { describe, expect, it } from "vitest";
import { scoreJobRecommendation, seniorityFraction, SCORE_PART_MAX } from "../recommendations";
import { displaySumScore } from "@/lib/matcher/scoring";

describe("seniorityFraction: the 0-100 scale", () => {
  it("is full credit at the reader's own level and 50 two levels above it", () => {
    expect(seniorityFraction(0)).toBe(1);
    // One level up is two thirds: "match 100, do level upar 50" fixes the two-level point, and a hyperbolic decay is
    // what keeps the part from ever landing on a flat 0 - which on the panel reads as "nothing measured".
    expect(seniorityFraction(1)).toBeCloseTo(0.6, 6);
    expect(seniorityFraction(2)).toBeCloseTo(0.5, 6);
    expect(seniorityFraction(3)).toBeCloseTo(0.4, 6);
    expect(seniorityFraction(4)).toBeCloseTo(0.3, 6);
  });

  it("falls with every level of stretch and never reaches zero", () => {
    const gaps = [0, 1, 2, 3, 4];
    for (let i = 1; i < gaps.length; i++) {
      expect(seniorityFraction(gaps[i]), `gap ${gaps[i]}`).toBeLessThan(seniorityFraction(gaps[i - 1]));
    }
    expect(seniorityFraction(10)).toBeGreaterThan(0);
  });

  it("at an equal distance a stretch now costs a little more than an overqualification", () => {
    // Reviewer's adaptation, 22 Dec 2026. The owner asked for the stretch side only - a match at 100 and two levels up
    // at 50 - and the side below the reader keeps the decay it already had, 1/(1+0.8*|gap|). At one level that makes a
    // stretch score 60 against 55.6 for the same distance downward, so the ordering this cell used to assert is
    // deliberately inverted. It is a consequence of his numbers, not a rule he stated.
    expect(seniorityFraction(1)).toBeGreaterThan(seniorityFraction(-1));
    expect(seniorityFraction(2)).toBeGreaterThan(seniorityFraction(-2));
    // His two anchors are untouched by that, and they are what this cell exists to keep: a match is 100 and two levels
    // up is 50.
    expect(seniorityFraction(0)).toBe(1);
    expect(seniorityFraction(2)).toBeCloseTo(0.5, 10);
  });
});

// One fixture, all four parts stated: skills 35/35, experience 30/30, industry 15/15, and only the level moving.
const reader = {
  roles: ["Frontend Engineer"],
  resumeProfile: { jobTitles: ["Senior Frontend Engineer"], skills: ["React", "TypeScript", "JavaScript"], yearsOfExperience: 4 },
} as any;
const base = {
  remote: true, remote_scope: "worldwide", job_type: "full-time", country_code: "IN", location: "Bengaluru, India",
  category: "engineering", description: "React TypeScript JavaScript frontend work.",
  skills: ["React", "TypeScript", "JavaScript"], posted_at: "2026-12-10", experience: "4 years",
};
const shown = (title: string) => displaySumScore(scoreJobRecommendation({ ...base, title }, reader).score);
const part = (title: string) => scoreJobRecommendation({ ...base, title }, reader).breakdown.seniorityScore;

describe("the scale as it reaches the card", () => {
  it("a level match is still the whole part, and the top of the number", () => {
    expect(part("Senior Frontend Engineer")).toBe(SCORE_PART_MAX.seniority);
    expect(shown("Senior Frontend Engineer")).toBe(99);
  });

  it("a two-level stretch sits at half the part, not the old 29%", () => {
    // The movement the owner chose, in absolute points of the printed number, measured on this fixture against
    // MATCH_SCORE_VERSION 14: Director 86 -> 90, Staff 89 -> 92, Senior match 99 -> 99. Pinned as numbers so a future
    // change to the curve cannot pass as noise.
    expect(part("Director of Engineering") / SCORE_PART_MAX.seniority).toBeCloseTo(0.5, 6);
    expect(shown("Director of Engineering")).toBe(90);
    expect(shown("Staff Frontend Engineer")).toBe(92);
  });

  it("a wrong level still ranks below a match, which is the whole point", () => {
    expect(shown("Director of Engineering")).toBeLessThan(shown("Senior Frontend Engineer"));
    expect(shown("Staff Frontend Engineer")).toBeLessThan(shown("Senior Frontend Engineer"));
    // And the gap is not a rounding difference: it is at least the seniority weight's worth of the number.
    expect(shown("Senior Frontend Engineer") - shown("Director of Engineering")).toBeGreaterThanOrEqual(5);
  });

  it("a two-level stretch and a two-level overqualification, in the order the owner's numbers give", () => {
    // Reviewer's adaptation, 22 Dec 2026, same reason as the cell above: with the above-posting side left as it was
    // and 50 at two levels up, the stretch now scores higher than the equal distance downward. The rule that a
    // Director or VP stays out of a mid reader's feed is a different rule, and it is asserted in
    // recommendationSeniority.test.ts.
    expect(shown("Director of Engineering")).toBeGreaterThan(shown("Junior Frontend Developer"));
    // A title that states no level at all is unstated, not a match and not a mismatch - it keeps the half credit the
    // mix gives every part nobody could measure, which is why it sits between the two.
    expect(part("Frontend Engineer")).toBe(0);
  });
});
