import { describe, expect, it } from "vitest";
import { jobMatchScore } from "../displayScore";
import { computeFitDiagnostics, displayMatchScore, toFitInput } from "../scoring";

const candidate = {
  confirmedAt: "2026-01-01T00:00:00.000Z",
  skills: ["react", "typescript"],
  titles: ["Frontend Engineer"],
} as never;

const unconfirmedCandidate = { ...(candidate as any), confirmedAt: null } as never;

const job: any = {
  id: "job-1",
  title: "Frontend Engineer",
  company: "Acme",
  location: "Remote",
  remote: true,
  category: "engineering",
  skills: [],
  description: "React and TypeScript. React and TypeScript. React and TypeScript.",
};

const proRow = { ...job, matchScore: 78, scoreRevision: "2026-12-01.p." };
const freeRow = { ...job, matchScore: 78, scoreRevision: "2026-12-01.f." };

describe("jobMatchScore gates", () => {
  it("prints the server score for Pro, resume or not", () => {
    expect(jobMatchScore(proRow, null, true, true, { allowLocalFit: false })).toBe(displayMatchScore(proRow, null));
    expect(jobMatchScore(proRow, candidate, true, true, { allowLocalFit: true })).toBe(displayMatchScore(proRow, null));
  });

  it("falls back to the local fit score only where the surface allows it", () => {
    const local = computeFitDiagnostics(candidate, toFitInput(job as never));
    const expected = displayMatchScore(job, local);
    expect(jobMatchScore(job, candidate, true, true, { allowLocalFit: true })).toBe(expected);
    // The tracker holds a stub, not the full row: it must never print a locally computed fit score.
    expect(jobMatchScore(job, candidate, true, true, { allowLocalFit: false })).toBeNull();
  });

  it("has no local fallback without a confirmed resume", () => {
    expect(jobMatchScore(job, null, true, true, { allowLocalFit: true })).toBeNull();
    expect(jobMatchScore(job, unconfirmedCandidate, true, true, { allowLocalFit: true })).toBeNull();
  });

  it("prints a Free score only with a signed-in session and a .f. revision tag", () => {
    expect(jobMatchScore(freeRow, null, false, true, { allowLocalFit: false })).toBe(displayMatchScore(freeRow, null));
  });

  it("hides a Pro-tagged revision from a Free user", () => {
    expect(jobMatchScore(proRow, null, false, true, { allowLocalFit: false })).toBeNull();
  });

  it("hides the score from a signed-out user even when the row carries one", () => {
    expect(jobMatchScore(freeRow, null, false, false, { allowLocalFit: false })).toBeNull();
    expect(jobMatchScore(freeRow, null, false, false, { allowLocalFit: true })).toBeNull();
  });

  it("never computes a local fit score for Free, even with a confirmed resume", () => {
    expect(jobMatchScore(job, candidate, false, true, { allowLocalFit: true })).toBeNull();
  });

  it("shows nothing without a row or without a usable server score", () => {
    expect(jobMatchScore(null as never, candidate, true, true, { allowLocalFit: true })).toBeNull();
    expect(jobMatchScore({ ...job, matchScore: null }, candidate, true, true, { allowLocalFit: false })).toBeNull();
    expect(jobMatchScore({ ...job, matchScore: Number.NaN }, candidate, true, true, { allowLocalFit: false })).toBeNull();
  });
});
