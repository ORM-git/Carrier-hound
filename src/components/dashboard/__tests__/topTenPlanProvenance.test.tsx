// @vitest-environment jsdom
// Sibling 4 of issue row 39 used to live here: TopTenCompatibleJobs passed a bare `isPro` boolean into
// TailorResumeModal, which treats a boolean prop as a definitive answer, so a paying user with an unknown plan
// answer saw "Unlock AI Resume Tailoring" and a /pricing CTA.
//
// 29 Dec 2026: the card's two tailoring buttons were removed, so the component can no longer open that modal at all
// and the forwarding path those cells observed is unreachable. Later the same day the modal itself was DELETED with
// its last entry points, so nothing can render that paywall anywhere; topTenRealChildren.test.tsx's modal cases went
// with it, and scripts/test-free-paywall-ai-gating.ts asserts both component files are absent. This file pins the
// removal.
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";

const ranked = vi.fn();
vi.mock("next/link", () => ({ default: ({ href, children, ...p }: any) => <a href={typeof href === "string" ? href : "#"} {...p}>{children}</a> }));
// Every dynamic child renders as a probe so the tailoring modal's isPro prop is observable.
vi.mock("next/dynamic", () => ({
  default: () => (props: any) => (
    <div data-testid="dynamic-probe" data-pro={props.isPro === undefined ? "undefined" : String(props.isPro)} />
  ),
}));
vi.mock("@/lib/jobs/service", () => ({
  getTopRankedJobsForCandidate: (...a: any[]) => ranked(...a),
  getLiveJobs: vi.fn(async () => ({ jobs: [], totalCount: 0, hasNextPage: false, nextCursor: null })),
}));
vi.mock("@/lib/tracker/storage", () => ({
  getTrackedApplications: vi.fn(async () => []),
  addApplicationToTracker: vi.fn(),
  removeApplicationFromTracker: vi.fn(),
}));
vi.mock("react-toastify", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn() }) }));
vi.mock("@/lib/api/stats", () => ({ useLiveStats: () => ({ totalJobs: 852 }) }));

import TopTenCompatibleJobs from "../TopTenCompatibleJobs";

const job = {
  id: "fx-1", title: "Role fx-1", company: "Co fx-1", location: "Remote",
  date: new Date().toISOString(), postedAt: new Date().toISOString(),
  salary: "", category: "engineering", remote: true, country: "US", type: "full-time",
  directSource: true, applyUrl: "https://careers.fx-1.invalid/1", description: "FIXTURE",
  skills: [], companyDomain: "fx-1.invalid",
};

beforeEach(() => {
  ranked.mockReset();
  ranked.mockResolvedValue([{ job, diagnostics: { score: 80 } }]);
});
afterEach(() => cleanup());

async function renderCard(props: any) {
  render(<TopTenCompatibleJobs candidate={{ id: "cand" } as any} {...props} />);
  // The ranked job has to be on screen first, or "no tailoring button" would pass on an empty card.
  await waitFor(() => expect(screen.getByText("Role fx-1")).toBeTruthy());
}

// 29 Dec 2026: the card's "AI Resume" and "Cover Letter" buttons are gone, so this file can no longer open the
// tailoring modal by clicking one - and the component's isPro forwarding it used to observe is unreachable code now.
// The plan-provenance cells therefore moved to the property they were really about, which is that a non-definitive
// plan never renders a paywall; topTenRealChildren.test.tsx holds that assertion by rendering the modal directly.
// What is pinned here is the removal itself, so a button cannot come back unnoticed.
describe("the job card offers no AI tailoring entry point", () => {
  it("a Pro reader with a ranked job gets no AI Resume button, no Cover Letter button, and no tailoring modal", async () => {
    await renderCard({ isPro: true, isProDefinitive: true });
    expect(screen.queryByText("AI Resume")).toBeNull();
    expect(screen.queryByText("Cover Letter")).toBeNull();
    expect(screen.queryByTestId("dynamic-probe")).toBeNull();
  });
});
