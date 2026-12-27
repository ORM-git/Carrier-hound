// @vitest-environment jsdom
// 27 Dec 2026, from the peer audit's third finding: the two reset paths appear to retain job-function state.
// `resetSessionFilters` (page.tsx:3661-3717) clears twenty-odd pieces of filter state and never touches
// `selectedJobFunction`, and its URL cleanup deletes every filter param except the three job-function ones. So a
// reader who presses Clear all with a pill or category picked keeps that pick: the chip stays, the feed stays narrowed,
// and the button that says it cleared the filters did not.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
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

const JOBS = [fixtureJob(1), fixtureJob(2)];
const address = () => `${window.location.pathname}${window.location.search}`;

async function mount(url: string) {
  window.history.replaceState(null, "", url);
  render(<JobsPage />);
  for (let i = 0; i < 6; i++) await act(async () => { await flush(); });
}

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  localStorage.clear();
  sessionStorage.clear();
  h.desktop = true;
  h.user = { id: "clear-all-user", email: "fixture@example.invalid" };
  h.isPro = true;
  h.transport = async () => page(JOBS, false, JOBS.length);
  h.router.replace.mockImplementation((u: string) => window.history.replaceState(null, "", u));
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/jobs");
});

describe("Clear all clears the job-function pick too", () => {
  it("drops the chip and the address params, like every other filter it clears", async () => {
    await mount("/jobs?jobFunctionCategory=Healthcare");
    // The pick is applied and on the bar before the reset - otherwise this cell proves nothing.
    expect(screen.getByLabelText("Remove job function filter Healthcare")).toBeTruthy();
    expect(address()).toContain("jobFunctionCategory=Healthcare");

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Clear all" }));
      await flush();
    });

    expect(screen.queryByLabelText(/remove job function filter/i)).toBeNull();
    expect(address()).not.toContain("jobFunctionCategory");
  });
});
