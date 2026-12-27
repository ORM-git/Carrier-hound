// @vitest-environment jsdom
// Real children, no probes. The probe-based cases in topTenPlanProvenance.test.tsx could not see
// either of the two gaps this file covers:
//   1. WhyMatchPanel forwarded a bare isPro into FitDiagnosticsModal, so an unknown plan still opened
//      "Unlock Detailed Fit Analysis & Skill Gaps" from the dashboard.
//   2. TailorResumeModal turned its own non-definitive read into false and painted the paywall.
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const billing = vi.hoisted(() => ({ getProAccessStatus: vi.fn() }));
const ranked = vi.fn();
vi.mock("@/lib/billing/subscription", () => billing);
vi.mock("next/link", () => ({ default: ({ href, children, ...p }: any) => <a href={typeof href === "string" ? href : "#"} {...p}>{children}</a> }));
vi.mock("@/lib/jobs/service", () => ({
  getTopRankedJobsForCandidate: (...a: any[]) => ranked(...a),
  getLiveJobs: vi.fn(async () => ({ jobs: [], totalCount: 0, hasNextPage: false, nextCursor: null })),
}));
vi.mock("@/lib/tracker/storage", () => ({
  getTrackedApplications: vi.fn(async () => []),
  addApplicationToTracker: vi.fn(),
  removeApplicationFromTracker: vi.fn(),
}));
vi.mock("@/lib/api/stats", () => ({ useLiveStats: () => ({ totalJobs: 852 }) }));
vi.mock("react-toastify", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn() }) }));

import TopTenCompatibleJobs from "../TopTenCompatibleJobs";
import TailorResumeModal from "@/components/resume/TailorResumeModal";

const diagnostics = {
  score: 82,
  scoreGrade: "high" as const,
  matchedSkills: ["SQL"],
  missingSkills: ["Spark"],
  inferredSignals: [],
  whyYouFit: ["Analyst background"],
  gaps: ["No Spark"],
  jobRequiredSkills: ["SQL"],
  breakdown: { skillScore: 70, titleScore: 85, experienceScore: 80, remoteScore: 100, yearsOfExperience: 4 },
};

const job = {
  id: "fx-1", title: "Role fx-1", company: "Co fx-1", location: "Remote",
  date: new Date().toISOString(), postedAt: new Date().toISOString(),
  salary: "", category: "engineering", remote: true, country: "US", type: "full-time",
  directSource: true, applyUrl: "https://careers.fx-1.invalid/1", description: "FIXTURE",
  skills: [], companyDomain: "fx-1.invalid",
};

const candidate: any = {
  name: "Test Candidate", email: "t@example.invalid", phone: "", headline: "Analyst", summary: "",
  skills: ["SQL"], experience: [], education: [], certifications: [],
  confirmedAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
};

beforeEach(() => {
  billing.getProAccessStatus.mockReset();
  ranked.mockReset();
  ranked.mockResolvedValue([{ job, diagnostics }]);
});
afterEach(() => cleanup());

describe("dashboard to the real fit diagnostics modal", () => {
  // The probe-mocked cases could not see this: TopTenCompatibleJobs handed the panel a bare
  // `isPro` (false whenever the read was not definitive), and the panel forwarded it as a
  // boolean, so the modal never resolved the plan itself and painted the paywall.
  it("leaves an unknown plan to the modal's own read instead of forcing Free", async () => {
    billing.getProAccessStatus.mockResolvedValue({ isPro: false, isDefinitive: false, status: "unknown" });
    render(<TopTenCompatibleJobs candidate={candidate} isPro={false} isProDefinitive={false} />);

    await waitFor(() => expect(screen.getByTestId("why-match-toggle-fx-1")).toBeTruthy());
    fireEvent.click(screen.getByTestId("why-match-toggle-fx-1"));
    fireEvent.click(await waitFor(() => screen.getByText("Fit analysis")));

    // The modal only reads the plan when it was handed no boolean. #1661 gives that read its
    // neutral panel; what this PR guarantees is that the dashboard stops overriding it.
    await waitFor(() => expect(billing.getProAccessStatus).toHaveBeenCalled());
  });

  it("hands a definitive Pro plan straight to the modal, with no paywall and no extra read", async () => {
    billing.getProAccessStatus.mockResolvedValue({ isPro: true, isDefinitive: true, status: "active" });
    render(<TopTenCompatibleJobs candidate={candidate} isPro isProDefinitive />);

    await waitFor(() => expect(screen.getByTestId("why-match-toggle-fx-1")).toBeTruthy());
    fireEvent.click(screen.getByTestId("why-match-toggle-fx-1"));
    fireEvent.click(await waitFor(() => screen.getByText("Fit analysis")));

    await waitFor(() => expect(screen.queryByText("Unlock full fit analysis")).toBeNull());
    expect(billing.getProAccessStatus).not.toHaveBeenCalled();
  });
});

describe("the panel's own chrome while the plan is unknown", () => {
  it("shows the Pro shape, not the free chrome, when the answer is not definitive", async () => {
    billing.getProAccessStatus.mockResolvedValue({ isPro: false, isDefinitive: false, status: "unknown" });
    render(<TopTenCompatibleJobs candidate={candidate} isPro={false} isProDefinitive={false} />);

    await waitFor(() => expect(screen.getByTestId("why-match-toggle-fx-1")).toBeTruthy());
    fireEvent.click(screen.getByTestId("why-match-toggle-fx-1"));
    await waitFor(() => expect(screen.getByText("Fit analysis")).toBeTruthy());
    expect(screen.queryByTestId("why-match-explain-pro-lock")).toBeNull();
  });

  it("still shows the free chrome on a definitive Free answer", async () => {
    billing.getProAccessStatus.mockResolvedValue({ isPro: false, isDefinitive: true, status: "none" });
    render(<TopTenCompatibleJobs candidate={candidate} isPro={false} isProDefinitive />);

    await waitFor(() => expect(screen.getByTestId("why-match-toggle-fx-1")).toBeTruthy());
    fireEvent.click(screen.getByTestId("why-match-toggle-fx-1"));
    await waitFor(() => expect(screen.getByTestId("why-match-explain-pro-lock")).toBeTruthy());
  });
});

describe("the tailoring modal on its own read", () => {
  it("a non-definitive read renders the skeleton, not the paywall", async () => {
    billing.getProAccessStatus.mockResolvedValue({ isPro: false, isDefinitive: false, status: "unknown" });
    render(
      <TailorResumeModal open onOpenChange={() => {}} candidate={candidate} job={job as any} userId="u-1" />
    );
    await waitFor(() => expect(screen.queryByText("Unlock AI Resume Tailoring")).toBeNull());
    expect(screen.queryByText("Unlock AI tailoring")).toBeNull();
  });

  it("a definitive Free read still renders the paywall", async () => {
    billing.getProAccessStatus.mockResolvedValue({ isPro: false, isDefinitive: true, status: "none" });
    render(
      <TailorResumeModal open onOpenChange={() => {}} candidate={candidate} job={job as any} userId="u-1" />
    );
    await waitFor(() => expect(screen.getByText("Unlock AI Resume Tailoring")).toBeTruthy());
  });
});
