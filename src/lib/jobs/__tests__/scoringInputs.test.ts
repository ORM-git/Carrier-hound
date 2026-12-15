import { describe, it, expect } from "vitest";
import { computeFitDiagnostics, toFitInput } from "@/lib/matcher/scoring";
import { deriveScoringInputs, leanScoringRow, readScoringInputs, SCORING_INPUTS_VERSION } from "@/lib/jobs/scoringInputs";

// The contract this file exists for: a row that carries its derived inputs scores exactly as the same row carrying its
// text. If that ever stops being true, a card's number changed because of where it was read from, which is the failure
// the whole design is shaped around.

const senior: any = {
  name: "S", email: "", phone: "", location: "Remote", headline: "Senior Backend Engineer", summary: "Ten years",
  skills: ["Python", "SQL"],
  experience: [{ id: "1", company: "X", role: "Engineer", startDate: "2014", endDate: "Present", bullets: ["a"], needsReview: false }],
  education: [], certifications: [], rawText: "x", confirmedAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
};
const graduate: any = { ...senior, headline: "Graduate Software Engineer", summary: "New grad", experience: [] };

const rows = {
  demanding: {
    id: "j1", title: "Senior Backend Engineer", company: "Acme", location: "Remote", remote: true, category: "engineering",
    description: "We are looking for a backend engineer with at least 8 years of experience building services in Python and SQL, owning production systems and mentoring the team.",
  },
  noDescription: {
    id: "j2", title: "Data Analyst", company: "Acme", location: "Remote", remote: true, category: "data",
    description: "",
    skills: ["SQL", "Excel"],
  },
  proseOnly: {
    id: "j3", title: "Platform Engineer", company: "Acme", location: "Remote", remote: true, category: "engineering",
    description: "Day to day you will write Terraform, look after Kubernetes clusters, tune Postgres and pair with product engineers on React screens. Five years of experience expected.",
  },
};

describe("a row carrying its derived inputs scores exactly as the same row carrying its text", () => {
  for (const [name, row] of Object.entries(rows)) {
    for (const [profileName, profile] of Object.entries({ senior, graduate })) {
      it(`${name} / ${profileName}`, () => {
        const full = computeFitDiagnostics(profile, toFitInput(row as any));
        const stored = deriveScoringInputs(row as any);
        const lean = leanScoringRow(row as any, stored);
        expect(lean).not.toBeNull();
        const carried = computeFitDiagnostics(profile, toFitInput(lean as any));
        expect(carried.score).toBe(full.score);
        expect(carried.matchedSkills).toEqual(full.matchedSkills);
        expect(carried.missingSkills).toEqual(full.missingSkills);
      });
    }
  }

  it("carries the years a posting states, so the requirement does not vanish with the text", () => {
    const stored = deriveScoringInputs(rows.demanding as any);
    expect(stored.requiredYearsMin).toBe(8);
    const lean = leanScoringRow(rows.demanding as any, stored)!;
    expect((lean as any).requiredYearsMin).toBe(8);
    expect((lean as any).description).toBe("");
  });

  it("a posting that states no years stores null and still scores the same", () => {
    const stored = deriveScoringInputs(rows.noDescription as any);
    expect(stored.requiredYearsMin).toBeNull();
    const full = computeFitDiagnostics(graduate, toFitInput(rows.noDescription as any));
    const carried = computeFitDiagnostics(graduate, toFitInput(leanScoringRow(rows.noDescription as any, stored) as any));
    expect(carried.score).toBe(full.score);
  });
});

describe("a stored value is trusted only when it is this version and this shape", () => {
  it("rejects another version, a non-array skill list, and a non-numeric year", () => {
    expect(readScoringInputs({ v: SCORING_INPUTS_VERSION + 1, skills: [], requiredYearsMin: null })).toBeNull();
    expect(readScoringInputs({ v: SCORING_INPUTS_VERSION, skills: "Python", requiredYearsMin: null })).toBeNull();
    expect(readScoringInputs({ v: SCORING_INPUTS_VERSION, skills: [], requiredYearsMin: "8" })).toBeNull();
    expect(readScoringInputs(null)).toBeNull();
  });

  it("accepts null years, which is a fact rather than a missing value", () => {
    expect(readScoringInputs({ v: SCORING_INPUTS_VERSION, skills: ["SQL"], requiredYearsMin: null }))
      .toEqual({ v: SCORING_INPUTS_VERSION, skills: ["SQL"], requiredYearsMin: null });
  });

  it("a row with nothing usable stored returns null, so the caller keeps reading the text", () => {
    expect(leanScoringRow(rows.demanding as any, { v: 99, skills: [], requiredYearsMin: null })).toBeNull();
    expect(leanScoringRow(rows.demanding as any, undefined)).toBeNull();
  });
});
