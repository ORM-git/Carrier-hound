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

  it("treats a stored 0 as missing, not as a statement (main, 23 Dec 2026)", () => {
    // A live audit found "0+ years" on 346 of 346 cards: the column holds 0 when nothing was extracted, so printing
    // it as a requirement is silence reading as a demand. A posting that really says "0+ years" states it in its own
    // text, and that path is untouched (the cell above).
    expect(statedMinExperienceYears({ requiredYearsMin: 0 })).toBeNull();
    expect(experienceFact({ requiredYearsMin: 0 })).toBeNull();
  });

  it("still parses the row's own body first", () => {
    expect(experienceFact({ description: "You bring 7+ years of experience in change management.", requiredYearsMin: 3 })).toBe("7+ yrs");
    expect(statedMinExperienceYears({ description: "You bring 7+ years of experience.", requiredYearsMin: 3 })).toBe(7);
  });

  it("still lets a display string the row carries win", () => {
    expect(experienceFact({ experience: "3 years exp", requiredYearsMin: 8 })).toBe("3 years exp");
  });

  it("outranks the older structured bounds, which are populated on no rows", () => {
    expect(experienceFact({ min_experience_years: 5, max_experience_years: 8, requiredYearsMin: 6 })).toBe("6+ yrs");
  });

  it("changes nothing for a row that does not carry the field", () => {
    expect(experienceFact({})).toBeNull();
    expect(statedMinExperienceYears({})).toBeNull();
    expect(experienceFact({ min_experience_years: 5, max_experience_years: 8 })).toBe("5-8 yrs");
  });

  it("reads the years off a row built the way the lean pool builds one", () => {
    const lean = leanScoringRow({ id: "x", title: "Backend Engineer" }, { v: 1, skills: ["Go"], requiredYearsMin: 12 });
    expect(lean).not.toBeNull();
    expect(statedMinExperienceYears(lean as any)).toBe(12);
  });
});
