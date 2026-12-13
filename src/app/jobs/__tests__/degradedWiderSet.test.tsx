// @vitest-environment jsdom
// Owner, 13 Dec, measured live: with an excluded skill on an onboarded profile the route's pool ran long, the cheap
// fallback served rows, the profile gate rejected all of them, and the page painted "Couldn't load jobs" over a list
// that existed. The route now ships those rows. This pins the page half: rows in hand render, with one line saying
// the set is wider than the filters, and the failure block is kept for a degraded answer that carries nothing.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { fixtureJob, flush, h, installBrowserStandIns, page, resetHarness } from "./jobsHarness";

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

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  localStorage.clear();
  window.history.replaceState(null, "", "/jobs");
  h.user = { id: "fx-pro", email: "pro@example.invalid" };
  h.isPro = true;
});
afterEach(() => {
  cleanup();
});

describe("a degraded feed answer that carries rows", () => {
  it("renders the rows and says the set is wider than the filters", async () => {
    h.transport = async () => ({ ...page([fixtureJob(1), fixtureJob(2)], false, 2), widerSet: true });
    render(<JobsPage />);
    await flush();

    const marker = await screen.findByTestId("feed-degraded-wider");
    expect(marker.textContent).toMatch(/wider than your filters/i);
    // The rows are on screen, and the failure block is not.
    await waitFor(() => expect(document.querySelectorAll("[data-job-id]").length).toBeGreaterThan(0));
    expect(screen.queryByTestId("search-degraded-state")).toBeNull();
    expect(document.body.textContent).not.toContain("Couldn't load jobs");
  });

  it("still shows the failure block when the degraded answer carried no rows", async () => {
    h.transport = async () => ({
      jobs: [],
      totalCount: null,
      nextCursor: null,
      hasNextPage: false,
      isDegraded: true,
      error: "degraded",
    });
    render(<JobsPage />);
    await flush();

    await waitFor(() => expect(screen.getByTestId("search-degraded-state")).toBeTruthy());
    expect(screen.queryByTestId("feed-degraded-wider")).toBeNull();
  });
});
