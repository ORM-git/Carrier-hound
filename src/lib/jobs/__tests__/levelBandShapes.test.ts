import { describe, it, expect } from "vitest";
import { scoreJobRecommendation } from "../recommendations";
import { ZERO_MATCH_DISPLAY, remapMatchScore } from "@/lib/matcher/scoring";

// Owner, 15 Dec, via main: the corpus has no years field on any of its postings, so it cannot tell a stated-years row
// from a silent one and cannot prove the band works. This fixture is the one that does: one posting per shape, each
// stating (or not) exactly what that shape is about.
//
// The invariants here are the ones that must hold whatever the weights are - ordering between shapes, and the zero
// floor. The per-shape movement bounds are deliberately not asserted yet: the weight shape is still being chosen, and a
// bound written against an undecided weight set would pin the wrong number.
const reader = {
  roles: ["Frontend Engineer"],
  resumeProfile: { jobTitles: ["Senior Frontend Engineer"], skills: ["React", "TypeScript", "JavaScript"], yearsOfExperience: 4 },
} as any;
const base = {
  remote: true, remote_scope: "worldwide", job_type: "full-time", country_code: "IN", location: "Bengaluru, India",
  category: "engineering", description: "React TypeScript frontend", skills: ["React", "TypeScript"], posted_at: "2026-12-10",
};
const nothingInCommon = { title: "Warehouse Operative", category: "logistics", skills: [] as string[], description: "Forklift and pallets" };
const display = (job: any) => remapMatchScore(scoreJobRecommendation(job, reader).score);

const SHAPES = {
  yearsMetLevelMatch: { ...base, title: "Senior Frontend Engineer", experience: "4 years" },
  yearsNotMetLevelMatch: { ...base, title: "Senior Frontend Engineer", experience: "8 years" },
  yearsMetTwoLevelsAbove: { ...base, title: "Director of Engineering", experience: "4 years" },
  yearsUnstatedStrongFit: { ...base, title: "Senior Frontend Engineer", experience: null },
  yearsUnstatedNoFit: { ...base, ...nothingInCommon, experience: null },
  yearsMetOnlyFit: { ...base, ...nothingInCommon, experience: "2 years" },
  levelUnstatedYearsMet: { ...base, title: "Frontend Engineer", experience: "4 years" },
};

describe("the level band, one posting per shape", () => {
  it("a row that meets everything outranks a row whose only fit is the years requirement", () => {
    expect(display(SHAPES.yearsMetLevelMatch)).toBeGreaterThan(display(SHAPES.yearsMetOnlyFit) + 20);
  });

  it("a row that meets everything outranks a row that lists no years but matches skills and industry", () => {
    expect(display(SHAPES.yearsMetLevelMatch)).toBeGreaterThan(display(SHAPES.yearsUnstatedStrongFit));
  });

  it("missing the years requirement costs, with the level held equal", () => {
    expect(display(SHAPES.yearsMetLevelMatch)).toBeGreaterThan(display(SHAPES.yearsNotMetLevelMatch));
  });

  it("a posting two levels above the reader never outranks a level match", () => {
    expect(display(SHAPES.yearsMetLevelMatch)).toBeGreaterThanOrEqual(display(SHAPES.yearsMetTwoLevelsAbove));
  });

  it("silence on the level is not better than stating and matching it", () => {
    // The inversion this fixture was built to catch: half credit for an unmeasured part (0.5) is more than a banded
    // part can earn by being measured and matched (its ceiling is 0.2), so a posting that said nothing about level used
    // to outrank one that said Senior and matched. A banded part nobody could measure is credited at the band's top.
    expect(display(SHAPES.levelUnstatedYearsMet)).toBeLessThanOrEqual(display(SHAPES.yearsMetLevelMatch));
  });

  it("a row nothing matched still prints the zero floor, whether or not the posting lists years", () => {
    expect(display(SHAPES.yearsUnstatedNoFit)).toBe(ZERO_MATCH_DISPLAY);
  });

  // The movement contract, in absolute points of the printed number, measured against MATCH_SCORE_VERSION 12 on
  // origin/main. Stated as numbers, not as "a couple of points", so a future run cannot disagree about where the line is.
  //   fully matched row (years met + level match)  99.0 -> 90.9   all of it the seniority part going from full credit
  //                                                               to the band ceiling, which is the change that was asked for
  //   years unstated, strong fit (his 84 shape)    90.2 -> 81.8   the unstated years part leaving the half credit
  //   years met, only fit                          61.2 -> 50.0   experience carries less of the number than it did
  it("moves each shape by no more than its stated bound", () => {
    const bounds = {
      yearsMetLevelMatch: { old: 99.0, max: 10 },
      yearsUnstatedStrongFit: { old: 90.2, max: 9 },
      yearsMetOnlyFit: { old: 61.2, max: 12 },
    } as const;
    for (const [key, b] of Object.entries(bounds)) {
      const now = display((SHAPES as any)[key]);
      expect(Math.abs(now - b.old), `${key}: ${b.old} -> ${now}`).toBeLessThanOrEqual(b.max);
    }
  });

  it("a row whose only fit is the years requirement stays above the floor and below a real fit", () => {
    expect(display(SHAPES.yearsMetOnlyFit)).toBeGreaterThan(ZERO_MATCH_DISPLAY);
    expect(display(SHAPES.yearsMetOnlyFit)).toBeLessThan(display(SHAPES.yearsUnstatedStrongFit));
  });
});
