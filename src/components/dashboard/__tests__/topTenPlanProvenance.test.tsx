// @vitest-environment jsdom
// Sibling 4 of issue row 39. TopTenCompatibleJobs passed a bare `isPro` boolean into
// TailorResumeModal, which treats a boolean prop as a definitive answer. With an unknown plan answer
// that boolean is false, so the modal rendered "Unlock AI Resume Tailoring" with a /pricing CTA to a
// paying user. While the answer is not definitive the component now forwards undefined and the modal
// resolves the plan itself, which renders a skeleton rather than a paywall.
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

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

async function openTailor(props: any) {
  render(<TopTenCompatibleJobs candidate={{ id: "cand" } as any} {...props} />);
  await waitFor(() => expect(screen.getByText("AI Resume")).toBeTruthy());
  fireEvent.click(screen.getByText("AI Resume"));
  await waitFor(() => expect(screen.getByTestId("dynamic-probe")).toBeTruthy());
}

describe("the dashboard passes a plan only when it is definitive", () => {
  it("a non-definitive answer forwards no plan, so the modal resolves it itself", async () => {
    await openTailor({ isPro: false, isProDefinitive: false });
    expect(screen.getByTestId("dynamic-probe").getAttribute("data-pro")).toBe("undefined");
  });

  it("a definitive Free answer still forwards Free", async () => {
    await openTailor({ isPro: false, isProDefinitive: true });
    expect(screen.getByTestId("dynamic-probe").getAttribute("data-pro")).toBe("false");
  });

  it("a definitive Pro answer still forwards Pro", async () => {
    await openTailor({ isPro: true });
    expect(screen.getByTestId("dynamic-probe").getAttribute("data-pro")).toBe("true");
  });
});
