// @vitest-environment jsdom
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import MatchScoreBadge from "../MatchScoreBadge";
import { computeFitDiagnostics, displayMatchScore } from "@/lib/matcher/scoring";

vi.mock("next/link", () => ({ default: ({ children, ...props }: any) => <a {...props}>{children}</a> }));
vi.mock("next/dynamic", () => ({ default: () => () => null }));

afterEach(cleanup);

const candidate = {
  confirmedAt: "2026-01-01T00:00:00.000Z",
  skills: ["react", "typescript"],
  titles: ["Frontend Engineer"],
} as never;

const job = {
  id: "job-1",
  title: "Frontend Engineer",
  company: "Acme",
  location: "Remote",
  remote: true,
  category: "engineering",
  skills: [],
  description: "React and TypeScript. React and TypeScript. React and TypeScript.",
};

describe("MatchScoreBadge display contract", () => {
  it("prints the row's server score, not the local fit score", () => {
    // The local fit score for this job is not 50, so printing anything else fails here.
    const local = computeFitDiagnostics(candidate, job as never);
    expect(local.score).not.toBe(50);
    render(<MatchScoreBadge job={{ ...job, matchScore: 50 }} candidateProfile={candidate} />);
    expect(screen.getByText("50%")).toBeTruthy();
  });

  it("falls back to the one remapped display score when the row carries none", () => {
    const local = computeFitDiagnostics(candidate, job as never);
    const expected = displayMatchScore(job as never, local);
    render(<MatchScoreBadge job={job} candidateProfile={candidate} />);
    expect(screen.getByText(`${expected}%`)).toBeTruthy();
  });

  it("rounds the fractional example before rendering the badge", () => {
    const { container } = render(<MatchScoreBadge job={{ ...job, matchScore: 90.21 }} candidateProfile={candidate} resolvedScore={90.21} />);
    expect(screen.getByText("90%")).toBeTruthy();
    expect(container.querySelector('[title="Fit Score: 90% match."]')).toBeTruthy();
  });

  it.each([100, 99.5])("prints %s as a whole-number percentage", (score) => {
    const { container } = render(<MatchScoreBadge job={{ ...job, matchScore: score }} candidateProfile={candidate} resolvedScore={score} />);
    expect(screen.getByText("100%")).toBeTruthy();
    expect(container.querySelector('[title="Fit Score: 100% match."]')).toBeTruthy();
    expect(container.textContent).not.toContain("100.0");
  });
});

// Owner, 13 Dec: a computed 0 prints no chip at all. A tracker or radar row with no badge reads as "no score yet"; a
// badge reading "0% Match" (or just "Match") reads as broken.
describe("a computed zero gets no chip", () => {
  it("prints nothing for a resolved score of 0", () => {
    const { container } = render(<MatchScoreBadge job={{ ...job, matchScore: 0 }} candidateProfile={candidate} resolvedScore={0} />);
    expect(container.textContent || "").not.toMatch(/\d+%/);
    expect(container.textContent || "").not.toContain("Match");
    expect(container.querySelector("a, span, button")).toBeNull();
  });

  it("still prints a computed positive score and its Match label", () => {
    render(<MatchScoreBadge job={{ ...job, matchScore: 74 }} candidateProfile={candidate} resolvedScore={74} />);
    expect(screen.getByText("74%")).toBeTruthy();
    expect(screen.getByText("Match")).toBeTruthy();
  });
});
