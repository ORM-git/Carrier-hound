// The owner's composition, 13 Dec: skills + relevant experience + seniority + industry + years, 0-100, +15 when the
// subtotal is under 80, location/job type/recency out. These tests pin the three rules that matter more than the
// weights: an absent part is not a zero, no part reaches the top band alone, and a thin number is both marked and capped.
import { describe, expect, it } from "vitest";
import {
  BELOW_EIGHTY_BOOST, BOOST_MIN_COVERAGE, COMPOSITION_PARTS, COMPOSITION_WEIGHTS, composeMatchScore,
} from "@/lib/jobs/matchComposition";

const none = { skills: null, experience: null, seniority: null, industry: null, years: null } as const;
const all = (v: number) => ({ skills: v, experience: v, seniority: v, industry: v, years: v });

describe("the composition", () => {
  it("weights sum to 100 and the parts are the owner's five, in his order", () => {
    expect(Object.values(COMPOSITION_WEIGHTS).reduce((a, b) => a + b, 0)).toBe(100);
    expect([...COMPOSITION_PARTS]).toEqual(["skills", "experience", "seniority", "industry", "years"]);
  });

  it("nothing computable prints no number at all, never 0 and never 50", () => {
    const r = composeMatchScore(none);
    expect(r.score).toBeNull();
    expect(r.present).toEqual([]);
    expect(r.absent).toEqual([...COMPOSITION_PARTS]);
  });

  it("an absent part contributes nothing and is named, not scored zero", () => {
    const r = composeMatchScore({ ...none, seniority: 1, experience: 1 });
    expect(r.absent).toEqual(["skills", "industry", "years"]);
    expect(r.subtotal).toBe(40); // 20 seniority + 20 experience
    expect(r.coverage).toBe(0.4);
  });

  it("a single part cannot reach the top band on its own, and the number is marked", () => {
    const r = composeMatchScore({ ...none, seniority: 1 });
    expect(r.score).toBe(20);
    expect(r.limitedInformation).toBe(true);   // coverage 0.2 < 0.4: the mark
    expect(r.score!).toBeLessThan(80);         // the ceiling is the present parts' 20 points, not a cap
    expect(r.boostApplied).toBe(false);        // a boost here would be a strong claim on one dimension
  });

  it("the top band is arithmetically out of reach below 50% coverage, with no cap doing the work", () => {
    // The widest thin basis: every part present except skills (35), each at its maximum.
    const r = composeMatchScore({ ...none, experience: 1, seniority: 1, industry: 1, years: 1 });
    expect(r.coverage).toBe(0.65);             // 65 points of basis, so this one may reach the top band
    // Under 50% of basis the subtotal cannot exceed 49 whatever the values are.
    for (const thin of [
      { ...none, experience: 1, seniority: 1 },
      { ...none, seniority: 1, industry: 1 },
      { ...none, years: 1, industry: 1 },
    ]) {
      const t = composeMatchScore(thin);
      expect(t.coverage).toBeLessThan(0.5);
      expect(t.score!).toBeLessThanOrEqual(49);
      expect(t.score!).toBeLessThan(80);
    }
  });

  it("full coverage with a low subtotal is a weak match, not a thin measurement: no mark", () => {
    // Every part present (coverage 1.0) and every part weak: 5 + 4 + 4 + 3 + 2 = 18.
    const r = composeMatchScore({ skills: 0.15, experience: 0.2, seniority: 0.2, industry: 0.2, years: 0.2 });
    expect(r.coverage).toBe(1);
    expect(r.subtotal).toBe(18.25); // 35*0.15 + 20*0.2 + 20*0.2 + 15*0.2 + 10*0.2
    expect(r.limitedInformation).toBe(false);
    expect(r.boostApplied).toBe(true);          // subtotal < 80 and the basis is full
    expect(r.score).toBe(33); // 18.25 + 15, rounded
  });

  it("the +15 fires only at 50% coverage or better, and a 67 becomes 82", () => {
    // Full coverage, 67 earned: +15 applies.
    // 35*0.6 + 20 + 20 + 15*0.2 + 10*0.3 = 21 + 20 + 20 + 3 + 3 = 67
    const wide = composeMatchScore({ skills: 0.6, experience: 1, seniority: 1, industry: 0.2, years: 0.3 });
    expect(wide.coverage).toBe(1);
    expect(wide.subtotal).toBe(67);
    expect(wide.boostApplied).toBe(true);
    expect(wide.score).toBe(67 + BELOW_EIGHTY_BOOST);
    // 40% coverage: same subtotal cannot be reached, but the rule is the coverage that gates the boost.
    const thin = composeMatchScore({ ...none, seniority: 1, experience: 1 });
    expect(thin.coverage).toBeLessThan(BOOST_MIN_COVERAGE);
    expect(thin.boostApplied).toBe(false);
  });

  it("79 becomes 94, and the boost never pushes past 100", () => {
    // 35 + 20 + 20 + 15*0.2 + 10*0.1 = 35 + 20 + 20 + 3 + 1 = 79, +15 = 94
    expect(composeMatchScore({ skills: 1, experience: 1, seniority: 1, industry: 0.2, years: 0.1 }).score).toBe(94);
    expect(composeMatchScore(all(1)).score).toBe(100);
  });

  it("at exactly 40% coverage the number prints without the limited mark", () => {
    const r = composeMatchScore({ ...none, seniority: 1, experience: 1 });
    expect(r.limitedInformation).toBe(false);
    expect(r.score).toBe(40);
  });
});
