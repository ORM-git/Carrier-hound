import { describe, expect, it } from "vitest";
import { statedMinExperienceYears } from "@/lib/jobs/jobFacts";
import { sharedRawScore } from "@/lib/jobs/displayScore";
import { deriveScoringInputs, leanScoringRow, needsScoringInputsDerivation, readScoringInputs, scoringInputsForIngestRow, scoringInputsForLateBody } from "@/lib/jobs/scoringInputs";

const cases = [
  ["two years written out", "Applicants should have two years of experience building internal tools and maintaining technical documentation.", 2],
  ["highest stated minimum", "At least 2 years of experience with automated testing. At least 7 years of professional experience is required for this position.", 7],
  ["employer history is not a requirement", "Our company was founded over 18 years ago. We build industrial monitoring systems and work across several countries.", null],
  ["a ceiling is not a minimum", "Up to 3 years of experience is welcome. The team will train new hires on our software and methods.", 0],
  ["a single range preserves its lower bound", "Applicants need 3 to 5 years of experience in software development and maintenance.", 3],
] as const;

const reader = { resumeProfile: { jobTitles: ["Software Engineer"], skills: ["Python", "SQL"], yearsOfExperience: 1 } };
const now = Date.UTC(2026, 11, 18, 4);

describe("the derived input uses the years minimum the full-text feed actually scores", () => {
  it.each(cases)("%s", (_label, description, expected) => {
    const row = { id: "test-job", title: "Software Engineer", description, category: "engineering", skills: ["Python", "SQL"], posted_at: "2026-12-17T00:00:00Z" };
    expect(statedMinExperienceYears(row), "full-text feed minimum").toBe(expected);
    const derived = deriveScoringInputs(row);
    expect(derived.v).toBe(2);
    expect(derived.requiredYearsMin, "minimum carried by derived inputs").toBe(expected);
    const lean = leanScoringRow(row, derived)!;
    expect(statedMinExperienceYears(lean), "minimum seen by the scorer without the body").toBe(expected);
    expect(sharedRawScore(lean, reader, true, now)).toBe(sharedRawScore(row, reader, true, now));
  });
});


it("keeps a v1 value readable without making ordinary ingest replace it", () => {
  const row = { title: "Software Engineer", description: cases[0][1], category: "engineering" };
  const old = { v: 1, from: row.description.length, requiredYearsMin: null, skills: ["Python"] };
  expect(readScoringInputs(old)).toEqual(old);
  expect(leanScoringRow(row, old)?.requiredYearsMin).toBeNull();
  expect(needsScoringInputsDerivation(old, row.description.length)).toBe(false);
  expect(scoringInputsForLateBody(old, row)).toEqual({});
  expect(scoringInputsForIngestRow(row, row.category).scoring_inputs).toMatchObject({ v: 2, requiredYearsMin: 2 });
  expect(scoringInputsForLateBody(null, row).scoring_inputs).toMatchObject({ v: 2, requiredYearsMin: 2 });
});
