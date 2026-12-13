/**
 * Display-only seniority looseness (owner, 11 Dec: "Experience level skill and industry experience ke hisab se thoda
 * loose karke marking me"). A seniority rejection is an eligibility decision - right for ordering, wrong to print,
 * because a row that fits on role, location and skills printed the same floor as a row that fits on nothing.
 *
 * The acceptance test the design was written around: two rows that both fail the field gate but differ in fit must
 * not print the same number. Ranking keeps every gate; country, salary and relevance stay hard on both paths.
 */
import { describe, expect, it } from "vitest";
import { rankJobsByRecommendation, scoreJobRecommendation } from "../recommendations";
import { sharedDisplayBreakdown, sharedDisplayScore } from "../displayScore";
import { MATCH_SCORE_VERSION, MATCH_SCORE_FLOOR } from "@/lib/matcher/scoring";

const NOW = Date.parse("2026-12-13T00:00:00Z");
const MID: any = {
  roles: ["Software Engineer"], experienceLevel: "mid", remotePreference: "remote", employmentTypes: ["full-time"],
  locations: ["India"], country: "India", countryCode: "IN", skills: ["React", "TypeScript", "Node.js"],
};
const ENTRY: any = { ...MID, experienceLevel: "entry" };

const row = (over: Record<string, unknown> = {}) => ({
  id: "d1", title: "Director of Engineering", category: "engineering", location: "Bengaluru, India", remote: false,
  job_type: "full-time", country_code: "IN", skills: ["React", "TypeScript", "Node.js"],
  posted_at: new Date(NOW - 3600e3).toISOString(), ...over,
});

describe("a seniority rejection is shown as a penalty, not printed as the floor", () => {
  it("two rows that both fail the field gate but differ in fit do not print the same number", () => {
    const fits = sharedDisplayScore(row(), MID);
    const misses = sharedDisplayScore(row({ skills: ["COBOL", "Fortran"] }), MID);
    expect(fits).not.toBe(misses);
    expect(fits!).toBeGreaterThan(misses!);
  });

  it("an entry seeker's rejected senior role still scores by fit instead of collapsing", () => {
    const a = sharedDisplayScore(row({ title: "Senior Software Engineer", skills: ["React", "TypeScript"] }), ENTRY);
    const b = sharedDisplayScore(row({ title: "Senior Software Engineer", skills: ["COBOL"] }), ENTRY);
    expect(a).not.toBe(b);
    expect(a!).toBeGreaterThan(b!);
  });

  it("the breakdown on the display path reflects the fit, not a zeroed row", () => {
    const parts = sharedDisplayBreakdown(row(), MID);
    expect(parts!.role).toBeGreaterThan(0);
    expect(parts!.level).toBeGreaterThanOrEqual(0);
  });
});

describe("ranking keeps every gate", () => {
  it("a director title is still excluded from the ranked feed for a mid-level reader", () => {
    const scored = scoreJobRecommendation(row(), MID, NOW);
    expect(scored.score).toBe(0);
    const ranked = rankJobsByRecommendation([row()], MID, NOW);
    expect(ranked.length).toBe(0);
  });

  it("an entry seeker still gets no ranked senior role", () => {
    expect(scoreJobRecommendation(row({ title: "Senior Software Engineer" }), ENTRY, NOW).score).toBe(0);
  });
});

describe("country, salary and relevance stay hard on the display path too", () => {
  it("a country-mismatched row prints the floor, not a fit score", () => {
    const other = row({ title: "Software Engineer", location: "Austin, TX", country_code: "US", remote: false, country: "United States" });
    const inCountry = row({ title: "Software Engineer" });
    expect(sharedDisplayScore(other, MID)).toBe(MATCH_SCORE_FLOOR);
    expect(sharedDisplayScore(inCountry, MID)!).toBeGreaterThan(MATCH_SCORE_FLOOR);
  });

  it("an irrelevant row prints the floor", () => {
    const irrelevant = row({ title: "Registered Nurse", category: "healthcare", skills: ["patient care"] });
    expect(sharedDisplayScore(irrelevant, MID)).toBe(MATCH_SCORE_FLOOR);
  });
});

describe("what the owner will notice, recorded rather than discovered", () => {
  it("a director-level reader on a junior-titled role reads 59, not the 90s, and ranking still drops it", () => {
    const director: any = { ...MID, experienceLevel: "director" };
    const junior = row({ title: "Junior Software Engineer", skills: ["React", "TypeScript"] });
    const shown = sharedDisplayScore(junior, director);
    expect(shown!).toBeGreaterThan(50);
    expect(shown!).toBeLessThan(70);
    expect(scoreJobRecommendation(junior, director, NOW).score).toBe(0);
  });

  it("a director-level reader on an untitled mid role reads in the 90s, and that is not this change", () => {
    // No gate fires for either path here - the row is not labelled junior - so the display was already showing this
    // before the looseness. Recorded because it is the number he will notice, and it is a level-lookup problem.
    const director: any = { ...MID, experienceLevel: "director" };
    const plain = row({ title: "Software Engineer", skills: ["React", "TypeScript"] });
    expect(sharedDisplayScore(plain, director)!).toBeGreaterThan(85);
    expect(scoreJobRecommendation(plain, director, NOW).score).toBeGreaterThan(50);
  });
});

describe("cached display scores are invalidated", () => {
  it("the score version moved past the pre-looseness value", () => {
    // 4 is #2071's bump for the graded parts; this change adds its own so cached display scores drop again.
    expect(MATCH_SCORE_VERSION).toBeGreaterThanOrEqual(5);
  });
});

describe("the printed page is ordered by the number it prints", () => {
  it("a ranker-sorted page never prints a higher score below a lower one", () => {
    const pool = Array.from({ length: 40 }, (_, i) => row({
      id: `o${i}`,
      title: i % 4 === 0 ? "Director of Engineering" : i % 4 === 1 ? "Senior Software Engineer" : i % 4 === 2 ? "Software Engineer" : "Junior Software Engineer",
      skills: i % 3 === 0 ? ["React", "TypeScript"] : i % 3 === 1 ? ["COBOL"] : ["Node.js"],
      posted_at: new Date(NOW - 3600e3 * (i + 1)).toISOString(),
    }));
    const page = rankJobsByRecommendation(pool as any, MID, NOW);
    const printed = page.map((r: any) => sharedDisplayScore(r, MID, true, NOW) as number);
    for (let i = 1; i < printed.length; i++) expect(printed[i]).toBeLessThanOrEqual(printed[i - 1]);
    // The looseness is display-only, so a row the ranker rejected cannot sit on a page ordered by the ranker at all.
    const rejected = pool.filter((r) => rankJobsByRecommendation([r] as any, MID, NOW).length === 0);
    expect(rejected.length).toBeGreaterThan(0);
    for (const r of rejected) expect(page.some((p: any) => p.id === r.id)).toBe(false);
  });
});
