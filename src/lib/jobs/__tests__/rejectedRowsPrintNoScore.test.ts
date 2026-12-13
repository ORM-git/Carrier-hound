/**
 * Owner, 13 Dec: a page of unrelated roles all read the same percentage. Measured, that number was never a fit score -
 * the relevance gate turned those rows away, they scored 0, and the display printed the floor (50) as if it were a
 * score. Twelve unrelated titles all display exactly 50 today for that reason.
 *
 * The rule this pins: a row a gate turned away prints no number. It is the same empty state the unscored Pro cards
 * already show ("Scored on your preferences"), so the page stops claiming a fit it never computed.
 */
import { describe, expect, it } from "vitest";
import { scoreJobRecommendation } from "../recommendations";
import { sharedDisplayBreakdown, sharedDisplayScore } from "../displayScore";

const NOW = Date.parse("2026-12-13T00:00:00Z");
const answers: any = {
  roles: ["Software Engineer"], experienceLevel: "mid", remotePreference: "remote", employmentTypes: ["full-time"],
  locations: ["India"], country: "India", countryCode: "IN", skills: ["React", "TypeScript"],
};
const row = (over: Record<string, unknown> = {}) => ({
  id: "r1", title: "Software Engineer", category: "engineering", location: "Bengaluru, India", remote: false,
  job_type: "full-time", country_code: "IN", skills: ["React"], posted_at: new Date(NOW - 3600e3).toISOString(), ...over,
});

const UNRELATED = ["Director of Land Development", "Enterprise Account Executive", "Registered Nurse", "Social Media Lead",
  "Product Analyst", "Discovery Operations Analyst", "Commercial Counsel", "Marketing Manager", "Staff Accountant",
  "VP Sales", "Executive Assistant", "Operations Coordinator"];

describe("a rejected row prints no score", () => {
  it("twelve unrelated roles do not display one repeated number - they display nothing", () => {
    const shown = UNRELATED.map((title, i) => sharedDisplayScore(row({ id: `u${i}`, title, category: "other", skills: null }), answers));
    expect(new Set(shown.map((v) => (v === null ? "none" : Math.round(v)))).size).toBe(1);
    expect(shown.every((v) => v === null)).toBe(true);
  });

  it("every gate kind reports itself, so the display can tell rejected from scored", () => {
    const relevance = scoreJobRecommendation(row({ title: "Registered Nurse", category: "healthcare", skills: null }), answers, NOW);
    expect(relevance.score).toBe(0);
    expect(relevance.rejected).toBe("relevance");

    const country = scoreJobRecommendation(row({ location: "Austin, TX", country_code: "US" }), answers, NOW);
    expect(country.rejected).toBe("country");

    const salary = scoreJobRecommendation(row({ salary_max: 1000, salary_min: 900, salary_currency: "INR" }), { ...answers, minSalary: 10_000_000, salaryCurrency: "INR" }, NOW);
    expect(salary.rejected).toBe("salary");
  });

  it("a seniority rejection keeps its number here: #2090 turns it into a penalty on this same path", () => {
    const senior = row({ title: "Senior Software Engineer" });
    expect(sharedDisplayScore(senior, { ...answers, experienceLevel: "entry" })).not.toBeNull();
  });

  it("a row that passes the gates still prints a number and a breakdown", () => {
    const shown = sharedDisplayScore(row(), answers);
    expect(shown).not.toBeNull();
    expect(sharedDisplayBreakdown(row(), answers)).not.toBeNull();
  });

  it("no saved answers still means no number, unchanged", () => {
    expect(sharedDisplayScore(row(), null)).toBeNull();
    expect(sharedDisplayBreakdown(row(), null)).toBeNull();
  });
});
