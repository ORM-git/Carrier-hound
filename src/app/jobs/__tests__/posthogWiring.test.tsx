// @vitest-environment jsdom
// PostHog wiring on the real /jobs page: job_viewed on detail open, job_apply_clicked on the detail
// Apply action, filter_changed when a filter set is applied. The facade is mocked; wiring only.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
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
import * as trackerStorage from "@/lib/tracker/storage";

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
  it("opening a job card captures job_viewed with the job's identity, once per detail identity", async () => {
    render(<JobsPage />);
    await flush();
    await waitFor(() => expect(document.querySelector('[data-testid="job-card"]')).toBeTruthy());
    fireEvent.click(screen.getAllByRole("heading", { name: "Fixture Analyst 1" })[0]);
    await flush();
    expect(captures("job_viewed")).toEqual([
      [
        "job_viewed",
        {
          job_id: "fx-1",
          job_city: "Bengaluru, Karnataka, India",
          job_country: "IN",
          job_level: "full-time",
          tab: "recommended",
        },
      ],
    ]);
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
    expect(captures("job_apply_clicked")).toEqual([
      [
        "job_apply_clicked",
        {
          job_id: "fx-1",
          destination_host: "careers.fixture-1.invalid",
          locked: false,
          is_pro: true,
        },
      ],
    ]);
    // The unlocked anchor is a real navigation, so the outbound event records the destination too.
    expect(captures("job_apply_outbound")).toEqual([
      ["job_apply_outbound", { job_id: "fx-1", destination_host: "careers.fixture-1.invalid" }],
    ]);
  });

  it("applying filters captures filter_changed", async () => {
    render(<JobsPage />);
    await flush();
    await waitFor(() => expect(document.querySelector('[data-testid="job-card"]')).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Open all filters drawer" }));
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    await flush();
    const calls = captures("filter_changed");
    expect(calls).toHaveLength(1);
    const [name, props] = calls[0];
    expect(name).toBe("filter_changed");
    expect(props).toMatchObject({ path: "/jobs", source: "drawer", tab: "recommended" });
    expect(Array.isArray(props.changed_keys)).toBe(true);
    expect(typeof props.active_filter_count).toBe("number");
  });

  it("a typed search captures its shape, never its words", async () => {
    render(<JobsPage />);
    await flush();
    await waitFor(() => expect(document.querySelector('[data-testid="job-card"]')).toBeTruthy());
    const box = screen.getByPlaceholderText("Search by title or company");
    fireEvent.change(box, { target: { value: "  data engineer AND remote " } });
    // the box debounces at 300ms before the query reaches the feed
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 400));
    });
    await flush();
    const calls = captures("search_submitted");
    expect(calls).toHaveLength(1);
    const props = calls[0][1];
    expect(props).toEqual({
      query_length: 24,
      query_words: 4,
      query_has_quotes: false,
      query_has_boolean_operators: true,
      active_filter_count: 0,
      active_filter_keys: [],
      tab: "recommended",
    });
    expect(JSON.stringify(calls)).not.toContain("engineer");
  });

  it("clearing the search captures search_cleared with the length it had", async () => {
    render(<JobsPage />);
    await flush();
    await waitFor(() => expect(document.querySelector('[data-testid="job-card"]')).toBeTruthy());
    const box = screen.getByPlaceholderText("Search by title or company");
    fireEvent.change(box, { target: { value: "analyst" } });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 400));
    });
    await flush();
    fireEvent.change(box, { target: { value: "" } });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 400));
    });
    await flush();
    expect(captures("search_cleared")).toEqual([["search_cleared", { previous_query_length: 7, tab: "recommended" }]]);
  });

  it("a search that finds nothing captures search_zero_results", async () => {
    h.transport = async () => page([], false, 0);
    render(<JobsPage />);
    await flush();
    const box = screen.getByPlaceholderText("Search by title or company");
    fireEvent.change(box, { target: { value: "nonexistent role" } });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 400));
    });
    await flush();
    const calls = captures("search_zero_results");
    expect(calls.length).toBeGreaterThan(0);
    expect(calls[0][1]).toMatchObject({ query_length: 16, query_words: 2, tab: "recommended" });
  });

  it("switching the sort order captures sort_changed", async () => {
    render(<JobsPage />);
    await flush();
    await waitFor(() => expect(document.querySelector('[data-testid="job-card"]')).toBeTruthy());
    fireEvent.click(screen.getAllByRole("button", { name: /Sort by Recommended/ })[0]);
    await flush();
    fireEvent.click(screen.getByText("Most recent"));
    await flush();
    expect(captures("sort_changed")).toEqual([
      ["sort_changed", { sort_from: "match", sort_to: "newest", tab: "recommended" }],
    ]);
  });

  it("saving and unsaving a job each capture their own event", async () => {
    // The harness refuses tracker writes by default; this test needs one real save to succeed.
    vi.mocked(trackerStorage.addApplicationToTracker).mockResolvedValueOnce(undefined as never);
    render(<JobsPage />);
    await flush();
    await waitFor(() => expect(document.querySelector('[data-testid="job-card"]')).toBeTruthy());
    fireEvent.click(screen.getAllByRole("heading", { name: "Fixture Analyst 1" })[0]);
    await flush();
    fireEvent.click(screen.getAllByRole("button", { name: "Save job" })[0]);
    await waitFor(() => expect(captures("job_saved").length).toBe(1));
    expect(captures("job_saved")[0][1]).toEqual({ job_id: "fx-1" });
    fireEvent.click(screen.getAllByRole("button", { name: "Unlike job" })[0]);
    await waitFor(() => expect(captures("job_unsaved").length).toBe(1));
    expect(captures("job_unsaved")[0][1]).toEqual({ job_id: "fx-1" });
  });
});
