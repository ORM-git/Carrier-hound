// @vitest-environment jsdom
// Owner, 13 Dec: no error page anywhere on the signed-in Pro path.
//
// A job row is data off the wire, and a card renders its title, salary, company, location and role as React children.
// One value of the wrong type used to throw during render, and a throw anywhere under /jobs reaches the route's error
// boundary: the whole page becomes "Unable to load jobs", taking the tabs, the filters and every other card with it.
// This mounts the real page with one malformed row and proves the list keeps the rest.
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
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

import JobsPage from "@/app/jobs/page";

// A title that is not a string is a React child of the wrong type: rendering it throws.
const BROKEN = { ...fixtureJob(2), title: { bad: "value" } } as unknown as ReturnType<typeof fixtureJob>;
const JOBS = [fixtureJob(1), BROKEN, fixtureJob(3)];

beforeEach(() => {
  installBrowserStandIns();
  resetHarness();
  h.user = { id: "fx-pro", email: "pro@example.invalid" };
  h.isPro = true;
  h.transport = async () => page(JOBS, false, JOBS.length);
  // The boundary reports through the same reporter every other client error uses; keep the test output readable.
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/jobs");
});

describe("one malformed row does not take the page", () => {
  it("renders the cards around a row that throws, instead of the route's error page", async () => {
    render(<JobsPage />);
    await flush();

    expect(screen.queryByText(/Unable to load jobs/i)).toBeNull();
    expect(screen.queryByText(/Something went wrong/i)).toBeNull();

    const cards = await screen.findAllByTestId("job-card");
    // The two healthy rows are still there; only the one that threw is gone.
    expect(cards).toHaveLength(2);
    expect(screen.getAllByText("Fixture Analyst 1").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Fixture Analyst 3").length).toBeGreaterThan(0);
  });
});
