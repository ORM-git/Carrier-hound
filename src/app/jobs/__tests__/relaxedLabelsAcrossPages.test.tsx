// @vitest-environment jsdom
// Row 356: the feed gives way one filter per page. Only page 1's labels reached the line above the list, so a reader three
// pages down was told about one dropped filter while three were gone.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { fixtureJob, flush, h, installBrowserStandIns, range, resetHarness } from "./jobsHarness";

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
  h.desktop = true;
  h.isPro = true;
  h.user = { id: "fx-356", email: "fixture@example.invalid" };
  localStorage.clear();
  window.history.replaceState(null, "", "/jobs?category=engineering");
});
afterEach(() => cleanup());

describe("the line above a relaxed list", () => {
  it("names the filters that every page gave up", async () => {
    const gaveUp: Record<number, string> = { 1: "Job type", 2: "Level", 3: "Location" };
    h.transport = async (opts: any) => {
      const n = Number(opts.page) || 1;
      return {
        jobs: range((n - 1) * 25 + 1, n * 25).map((i) => fixtureJob(i)),
        totalCount: null,
        hasNextPage: n < 3,
        nextCursor: n < 3 ? `cursor-${n}` : null,
        relaxed: { rungs: [gaveUp[n]], labels: [gaveUp[n]] },
      };
    };
    render(<JobsPage />);
    await flush();
    // Pages 2 and 3 are the page's own warm-up; nothing here scrolls.
    await waitFor(() => expect(screen.getByTestId("feed-relaxed").textContent).toContain("Job type, Level, Location"), { timeout: 8000 });
  }, 20000);
});
