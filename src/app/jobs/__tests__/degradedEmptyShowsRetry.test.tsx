// @vitest-environment jsdom
// Measured on live /jobs?country_code=IN: the feed route answered 200 in 8.7s with
// {"jobs":[],"totalCount":0,"degraded":"pool-timeout"} and the page kept the skeleton up. A response that arrives
// is a finished state: the user gets the retry state, never an indefinite skeleton and never "No positions
// currently found" (that would claim the list is empty when the server only said it timed out).
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { flush, h, installBrowserStandIns, resetHarness } from "./jobsHarness";

vi.mock("@/lib/jobs/service", async () => (await import("./jobsHarness")).jobsServiceMock());
vi.mock("@/lib/auth/session", async () => (await import("./jobsHarness")).sessionMock());
vi.mock("@/lib/billing/subscription", async () => (await import("./jobsHarness")).billingMock());
vi.mock("@/lib/tracker/storage", async () => (await import("./jobsHarness")).trackerMock());
vi.mock("@/lib/resume/storage", async () => (await import("./jobsHarness")).resumeStorageMock());
vi.mock("next/navigation", async () => (await import("./jobsHarness")).navigationMock());
vi.mock("@/lib/analytics/funnel", async () => (await import("./jobsHarness")).funnelMock());
vi.mock("@/lib/supabase/client", async () => (await import("./jobsHarness")).supabaseClientMock());
vi.mock("react-toastify", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn() }) }));

import JobsPage from "@/app/jobs/page";

async function mount(url: string) {
  window.history.replaceState(null, "", url);
  render(<JobsPage />);
  await flush();
}

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  h.desktop = true;
  h.user = { id: "u-degraded-empty", email: "degraded@test.local" };
  localStorage.clear();
  sessionStorage.clear();
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/jobs");
});

describe("a degraded answer that carries no rows", () => {
  it("is a finished state: retry shown, no skeleton left up, no claim that the list is empty", async () => {
    h.transport = async () => ({
      jobs: [],
      totalCount: 0,
      hasNextPage: false,
      nextCursor: null,
      isDegraded: true,
      error: "degraded",
    });
    await mount("/jobs?country_code=IN");
    expect(screen.queryByTestId("jobs-skeleton-list")).toBeNull();
    expect(screen.getByTestId("search-degraded-state")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Retry/i })).toBeTruthy();
    expect(screen.queryByText(/No positions currently found/)).toBeNull();
  });

  it("Retry re-issues the request instead of being a dead control", async () => {
    let calls = 0;
    h.transport = vi.fn(async () => {
      calls += 1;
      return { jobs: [], totalCount: 0, hasNextPage: false, nextCursor: null, isDegraded: true, error: "degraded" };
    });
    await mount("/jobs?country_code=IN");
    fireEvent.click(screen.getByRole("button", { name: /Retry/i }));
    // A dead Retry would leave the count at one: the tap has to issue a second request.
    await waitFor(() => expect(calls).toBe(2));
    await waitFor(() => expect(screen.getByTestId("search-degraded-state")).toBeTruthy());
  });

  it("a plain empty answer still reads as no results, not as a failure", async () => {
    h.transport = async () => ({ jobs: [], totalCount: 0, hasNextPage: false, nextCursor: null });
    await mount("/jobs?country_code=IN");
    expect(screen.queryByTestId("jobs-skeleton-list")).toBeNull();
    expect(screen.queryByTestId("search-degraded-state")).toBeNull();
  });
});
