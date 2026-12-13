import { describe, expect, it } from "vitest";
import { computeFitDiagnostics } from "@/lib/matcher/scoring";
import type { CandidateProfile } from "@/lib/resume/types";

/**
 * The years part of the match score now reads what the JOB asks for (13 Dec 2026). Until this change the part read
 * the candidate's years alone, so a job stating "7+ years" and a job stating "new grad" scored identically for the
 * same candidate.
 *
 * Band rule, approved by the owner: inside or above the stated band scores full, one year short scores 12, two or more
 * short scores 8. Over the band is not penalised here - the seniority rule owns over-qualification. A row that states
 * no figure keeps the old candidate-side ladder, because absent data must not become a penalty.
 */
const candWithYears = (years: number): CandidateProfile =>
  ({
    name: "A", email: "", phone: "", headline: "Engineer", summary: "", skills: ["Python"],
    experience: years > 0
      ? [{ title: "Engineer", company: "Acme", startDate: "2015-01-01", endDate: `20${String(15 + Math.round(years)).padStart(2, "0")}-01-01` }]
      : [],
    education: [], certifications: [],
    confirmedAt: "2026-11-01T00:00:00Z", updatedAt: "2026-11-02T00:00:00Z",
  }) as unknown as CandidateProfile;

const job = (description: string, title = "Backend Engineer") => ({
  id: "j1", title, company: "Acme", description, location: "Remote", remote: true, remote_scope: "worldwide",
  category: "engineering", skills: ["Python"],
});

describe("the years part compares the candidate to what the ad asks for", () => {
  it("scores full when the candidate meets the stated minimum", () => {
    expect(computeFitDiagnostics(candWithYears(7), job("You have 5+ years of experience.")).breakdown.experienceScore).toBe(15);
  });

  it("scores 12 when the candidate is one year short", () => {
    expect(computeFitDiagnostics(candWithYears(4), job("You have 5+ years of experience.")).breakdown.experienceScore).toBe(12);
  });

  it("scores 8 when the candidate is two or more years short", () => {
    expect(computeFitDiagnostics(candWithYears(2), job("You have 5+ years of experience.")).breakdown.experienceScore).toBe(8);
  });

  it("does not penalise being above a stated range", () => {
    expect(computeFitDiagnostics(candWithYears(10), job("2-4 years of product experience.")).breakdown.experienceScore).toBe(15);
  });

  it("keeps the old ladder when the ad states no figure", () => {
    expect(computeFitDiagnostics(candWithYears(7), job("Build services with the team.")).breakdown.experienceScore).toBe(15);
    expect(computeFitDiagnostics(candWithYears(2), job("Build services with the team.")).breakdown.experienceScore).toBe(12);
  });

  it("does not read a number that is not a years-of-experience requirement", () => {
    // "12 hour shifts, 3 days a week" must not become a 12-year requirement.
    expect(computeFitDiagnostics(candWithYears(7), job("12 hour shifts, 3 days a week, 401k match.")).breakdown.experienceScore).toBe(15);
  });
});
