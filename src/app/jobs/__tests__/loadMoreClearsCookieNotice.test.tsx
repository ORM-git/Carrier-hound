// @vitest-environment jsdom
// Owner, 15 Dec, measured live at 390px on build 3ae257a91a66: the cookie notice is fixed to the bottom of the
// viewport with z-50, and the "Load More Verified Positions" button sat underneath it - six taps landed on the
// notice's overlay instead of the button, and the same taps worked the moment the notice was dismissed. The notice
// stays exactly as it is (no consent gate, no redesign); the list's tail has to leave room for it, the way the
// footer already does with the same --cm-cookie-notice-height variable.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { GetJobsResult } from "@/lib/jobs/service";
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

const jobs = (ids: number[]) => ids.map((i) => fixtureJob(i));
const cursorPage = (ids: number[], nextCursor: string | null, hasNextPage = true): GetJobsResult => ({
  jobs: jobs(ids), totalCount: 500, hasNextPage, nextCursor,
});

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  localStorage.clear();
  sessionStorage.clear();
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/jobs");
});

describe("the load-more control clears the cookie notice", () => {
  it("leaves room for the notice's own height under the button, so a tap cannot land on the overlay", async () => {
    // A repeated cursor pauses the chain, which is when the page offers the button.
    h.transport = async ({ page: p }) => (p === 1 ? cursorPage(range(1, 25), "c1") : cursorPage(range(26, 30), "c1"));
    window.history.replaceState(null, "", "/jobs");
    render(<JobsPage />);
    await flush();
    const button = await screen.findByRole("button", { name: "Load More Verified Positions" }, { timeout: 10000 });
    // The block that holds the button is the page's last content: it carries the notice's measured height as bottom
    // padding, so the button sits above the fixed notice instead of underneath it.
    const block = button.parentElement as HTMLElement;
    // The padding is the notice's height alone: with the notice gone the variable is 0px, so the block keeps exactly
    // the spacing it had before this change. A base padding added to the variable would shift the tail for every reader.
    expect(block.className).toContain("pb-[var(--cm-cookie-notice-height,0px)]");
    expect(block.className).not.toContain("calc(");
    // The notice itself is untouched: nothing here raises the list above it in stacking order.
    expect(block.className).not.toContain("z-50");
    // And the control still works with the notice on screen - no consent is required to load more.
    fireEvent.click(button);
    await waitFor(() => expect(h.calls.length).toBeGreaterThan(2));
  });
});
