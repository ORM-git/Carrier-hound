// @vitest-environment jsdom
// PostHog wiring on the real /jobs page: job_viewed on detail open, job_apply_clicked on the detail
// Apply action, filter_changed when a filter set is applied. The facade is mocked; wiring only.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { flush, fixtureJob, h, installBrowserStandIns, page, resetHarness } from "./jobsHarness";

vi.mock("@/lib/jobs/service", async () => (await import("./jobsHarness")).jobsServiceMock());
vi.mock("@/lib/auth/session", async () => (await import("./jobsHarness")).sessionMock());
vi.mock("@/lib/billing/subscription", async () => (await import("./jobsHarness")).billingMock());
vi.mock("@/lib/tracker/storage", async () => (await import("./jobsHarness")).trackerMock());
vi.mock("@/lib/resume/storage", async () => (await import("./jobsHarness")).resumeStorageMock());
vi.mock("next/navigation", async () => (await import("./jobsHarness")).navigationMock());
vi.mock("@/lib/analytics/funnel", async () => (await import("./jobsHarness")).funnelMock());
vi.mock("@/lib/supabase/client", async () => (await import("./jobsHarness")).supabaseClientMock());
vi.mock("react-toastify", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn() }) }));

const ph = vi.hoisted(() => ({ phCapture: vi.fn(), phIdentify: vi.fn(), phReset: vi.fn(), initPostHog: vi.fn() }));
vi.mock("@/lib/analytics/posthog", () => ph);

import JobsPage from "@/app/jobs/page";

const USER = { id: "ph-wiring-user", email: "fixture@example.invalid" };
beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  localStorage.clear();
  sessionStorage.clear();
  Object.values(ph).forEach((f) => f.mockReset());
  h.user = USER;
  h.isPro = true;
  h.desktop = true;
  h.transport = async () => page([fixtureJob(1), fixtureJob(2)], false, 2);
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/jobs");
});

const captures = (name: string) => ph.phCapture.mock.calls.filter(([e]) => e === name);

describe("PostHog events on the jobs page", () => {
  it("opening a job card captures job_viewed with the job id, once per detail identity", async () => {
    render(<JobsPage />);
    await flush();
    await waitFor(() => expect(document.querySelector('[data-testid="job-card"]')).toBeTruthy());
    fireEvent.click(screen.getAllByRole("heading", { name: "Fixture Analyst 1" })[0]);
    await flush();
    expect(captures("job_viewed")).toEqual([["job_viewed", { jobId: "fx-1" }]]);
    await flush();
    expect(captures("job_viewed")).toHaveLength(1);
  });

  it("the detail Apply action captures job_apply_clicked with the open job id", async () => {
    render(<JobsPage />);
    await flush();
    await waitFor(() => expect(document.querySelector('[data-testid="job-card"]')).toBeTruthy());
    fireEvent.click(screen.getAllByRole("heading", { name: "Fixture Analyst 1" })[0]);
    await flush();
    const applyLabel = screen.getAllByText("Apply").find((el) => el.closest("button, a"));
    expect(applyLabel).toBeTruthy();
    fireEvent.click(applyLabel!.closest("button, a")!);
    await flush();
    expect(captures("job_apply_clicked")).toEqual([["job_apply_clicked", { jobId: "fx-1" }]]);
  });

  it("a change in the filter bar captures filter_changed for the feed", async () => {
    // The bar's own change path, not the drawer's: before this fix only handleApplyAllFiltersNow emitted, so a
    // location change straight from the bar was invisible.
    render(<JobsPage />);
    await flush();
    await waitFor(() => expect(document.querySelector('[data-testid="job-card"]')).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: /^Location filter:/ }));
    await flush();
    const radios = screen.getAllByRole("radio");
    expect(radios.length).toBeGreaterThan(0);
    fireEvent.click(radios[0]);
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    await flush();
    expect(captures("filter_changed")).toEqual([["filter_changed", { path: "/jobs" }]]);
  });

  it("applying filters captures filter_changed", async () => {
    render(<JobsPage />);
    await flush();
    await waitFor(() => expect(document.querySelector('[data-testid="job-card"]')).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Open all filters drawer" }));
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    await flush();
    expect(captures("filter_changed")).toEqual([["filter_changed", { path: "/jobs" }]]);
  });
});
