// @vitest-environment jsdom
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import TrackerMatchBadge from "../TrackerMatchBadge";
import { displayMatchScore } from "@/lib/matcher/scoring";

vi.mock("next/link", () => ({ default: ({ children, ...props }: any) => <a {...props}>{children}</a> }));
vi.mock("next/dynamic", () => ({ default: () => () => null }));

// The shared resume store: null by default, so the badge is exercised with and without a confirmed resume.
const store = vi.hoisted(() => ({ candidate: null as any }));
vi.mock("@/lib/resume/useCandidateProfile", () => ({ useSharedCandidateProfile: () => store.candidate }));

afterEach(() => {
  cleanup();
  store.candidate = null;
});

const app: any = {
  id: "app-1",
  title: "Frontend Engineer",
  company: "Acme",
  location: "Remote",
  salaryText: null,
  applyUrl: null,
};

// What /jobs would print for this row: the server score, clamped by the one display contract.
const proRow: any = { id: "job-1", title: "Frontend Engineer", company: "Acme", location: "Remote", matchScore: 78, scoreRevision: "2026-12-01.p." };
const proScore = displayMatchScore(proRow, null) as number;

const confirmedResume = {
  confirmedAt: "2026-01-01T00:00:00.000Z",
  skills: ["react", "typescript"],
  titles: ["Frontend Engineer"],
};

describe("TrackerMatchBadge", () => {
  it("prints the server score for a Pro user with no confirmed resume, not the add-resume prompt", () => {
    render(<TrackerMatchBadge app={app} row={proRow} isPro signedIn />);
    expect(screen.getByText(`${proScore}%`)).toBeTruthy();
    expect(screen.queryByText("Add resume to see match")).toBeNull();
  });

  it("prints the same number with a confirmed resume, and offers no breakdown that could disagree with it", () => {
    store.candidate = confirmedResume;
    render(<TrackerMatchBadge app={app} row={proRow} isPro signedIn />);
    expect(screen.getByText(`${proScore}%`)).toBeTruthy();
    // A breakdown computed from a tracked stub would show a different score one click in, so the resolved path is a chip.
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("renders nothing at all for a Free user on a Pro-tagged row", () => {
    const { container } = render(<TrackerMatchBadge app={app} row={proRow} isPro={false} signedIn />);
    expect(container.textContent).toBe("");
  });

  it("renders nothing when the row carries no server score", () => {
    const { container } = render(<TrackerMatchBadge app={app} row={{ ...proRow, matchScore: null }} isPro signedIn />);
    expect(container.textContent).toBe("");
  });
});
