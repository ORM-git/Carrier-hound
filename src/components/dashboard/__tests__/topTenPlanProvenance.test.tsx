// @vitest-environment jsdom
// Sibling 4 of issue row 39 used to live here: TopTenCompatibleJobs passed a bare `isPro` boolean into
// TailorResumeModal (deleted 29 Dec 2026 with the tailoring feature), which treated a boolean prop as a definitive answer, so a paying user with an unknown plan
// answer saw "Unlock AI Resume Tailoring" and a /pricing CTA.
//
// 29 Dec 2026: the card's two tailoring buttons were removed, so the component can no longer open that modal at all
// and the forwarding path those cells observed is unreachable. This file now pins the removal, and the absence guard
// in scripts/test-free-paywall-ai-gating.ts fails if the modal file comes back. The paywall property the old cells were
// about has no replacement here: the component they rendered is deleted, so nothing holds it any more.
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
// The cells that opened the modal are deleted with it: TailorResumeModal had no importer left, and its two cells in
// topTenRealChildren.test.tsx, the in-browser mount in test-url-state-assertions.ts, and the source checks in the
// paywall and cover-letter suites all went with the file. Nothing renders in its place, so the paywall property has no
// replacement assertion anywhere. What is genuinely lost is a class of coverage - a client component surviving an auth
// switch and a stale response - and it has no browser-level equivalent until tailoring returns. What is pinned here is
// the removal itself, so a button cannot come back unnoticed, together with the panel-chrome cells in
// topTenRealChildren.test.tsx and the file-absence guard in scripts/test-free-paywall-ai-gating.ts.
describe("the job card offers no AI tailoring entry point", () => {
  it("a Pro reader with a ranked job gets no AI Resume button, no Cover Letter button, and no tailoring modal", async () => {
    await renderCard({ isPro: true, isProDefinitive: true });
    expect(screen.queryByText("AI Resume")).toBeNull();
    expect(screen.queryByText("Cover Letter")).toBeNull();
    expect(screen.queryByTestId("dynamic-probe")).toBeNull();
  });
});
