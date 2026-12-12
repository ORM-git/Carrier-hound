// @vitest-environment jsdom
// Real jobs page with fixture data boundaries. Existing unknown-count fallback remains unchanged.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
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

const USER = { id: "applicant-truth-user", email: "fixture@example.invalid" };
beforeAll(installBrowserStandIns);
beforeEach(() => { resetHarness(); localStorage.clear(); h.user = USER; h.isPro = true; });
afterEach(() => { cleanup(); window.history.replaceState(null, "", "/jobs"); });

// The pill reads arrival only: first_seen_at inside a 24-hour window. posted_at and applicant count are not inputs,
// so the cases below vary them while holding arrival fixed, and vary arrival while holding the others fixed.
describe("Early applicant badge reads arrival only", () => {
  it.each([
    // arrival inside the window, whatever the count or the re-crawled posted_at says
    { label: "arrived 2 h ago, 1000 applicants", arrivalH: 2, postedH: 200, count: 1000, visible: true },
    { label: "arrived 2 h ago, 25 applicants", arrivalH: 2, postedH: 2, count: 25, visible: true },
    { label: "arrived 2 h ago, no applicant count", arrivalH: 2, postedH: 2, count: undefined, visible: true },
    { label: "arrived 23.5 h ago", arrivalH: 23.5, postedH: 2, count: undefined, visible: true },
    // arrival outside the window, even when posted_at was refreshed this morning
    { label: "arrived 30 h ago, posted_at 2 h ago", arrivalH: 30, postedH: 2, count: 5, visible: false },
    { label: "arrived 48 h ago", arrivalH: 48, postedH: 2, count: undefined, visible: false },
  ])("$label => badge $visible", async ({ arrivalH, postedH, count, visible }) => {
    const job = {
      ...fixtureJob(1),
      firstSeenAt: new Date(Date.now() - arrivalH * 3600e3).toISOString(),
      postedAt: new Date(Date.now() - postedH * 3600e3).toISOString(),
      applicantCount: count,
    };
    h.transport = async () => page([job], false, 1);
    window.history.replaceState(null, "", "/jobs");
    render(<JobsPage />);
    await flush();
    expect(screen.getAllByTestId("job-card")).toHaveLength(1);
    expect(screen.queryAllByText("Early applicant").length > 0).toBe(visible);
  });
});
