import { describe, expect, it } from "vitest";
import { experienceFact, statedMinExperienceYears } from "../jobFacts";
import { leanScoringRow } from "../scoringInputs";

/**
 * The years a lean row carries must reach the score.
 *
 * `leanScoringRow` has put `requiredYearsMin` on the row since 16 Dec, and the fit path has read it since then
 * (src/lib/matcher/scoring.ts). The recommendation scorer never did: it read statedMinExperienceYears, which reads
 * experienceFact, which read `experience`, the description and the structured bounds and nothing else. With the pool
 * about to carry scoring_inputs instead of description text, that made the experience part unstated on every row the
 * flag served - measured on 2,000 real rows: experience stated 0.0%, and the score p50 8 with 32.4% of rows on one
 * value. With this lookup, the same rows give 36.8% stated, p50 18 and 21.4% on the largest value.
 *
 * The first cell is the one that reds if the lookup is removed.
 */
describe("requiredYearsMin reaches the experience fact", () => {
  it("answers from the stored figure when the row has no body", () => {
    expect(experienceFact({ requiredYearsMin: 8 })).toBe("8+ yrs");
    expect(statedMinExperienceYears({ requiredYearsMin: 8 })).toBe(8);
  });

  it("treats a stored 0 as a statement, not as missing", () => {
    // "Up to N years" reads as 0: there is nothing for a reader to fall short of.
    expect(statedMinExperienceYears({ requiredYearsMin: 0 })).toBe(0);
    expect(experienceFact({ requiredYearsMin: 0 })).toBe("0+ yrs");
  });

  it("still parses the row's own body first", () => {
    expect(experienceFact({ description: "You bring 7+ years of experience in change management.", requiredYearsMin: 3 })).toBe("7+ yrs");
    expect(statedMinExperienceYears({ description: "You bring 7+ years of experience.", requiredYearsMin: 3 })).toBe(7);
  });

  it("still lets a display string the row carries win", () => {
    expect(experienceFact({ experience: "3 years exp", requiredYearsMin: 8 })).toBe("3 years exp");
  });

  it("is outranked by the stated pair, which is the field the years filter reads", () => {
    // 25 Dec 2026: the stored pair holds 170,846 rows and the filter reads it, so the chip answers from it first.
    // `requiredYearsMin` is the ingest's own single figure and stays as the last fallback, for a row the pair misses.
    expect(experienceFact({ experience_years_min: 5, experience_years_max: 8, requiredYearsMin: 6 })).toBe("5-8 yrs");
    expect(experienceFact({ requiredYearsMin: 6 })).toBe("6+ yrs");
  });

  it("changes nothing for a row that does not carry the field", () => {
    expect(experienceFact({})).toBeNull();
    expect(statedMinExperienceYears({})).toBeNull();
    expect(experienceFact({ experience_years_min: 5, experience_years_max: 8 })).toBe("5-8 yrs");
  });

  it("reads the years off a row built the way the lean pool builds one", () => {
    const lean = leanScoringRow({ id: "x", title: "Backend Engineer" }, { v: 1, skills: ["Go"], requiredYearsMin: 12 });
    expect(lean).not.toBeNull();
    expect(statedMinExperienceYears(lean as any)).toBe(12);
  });
});
