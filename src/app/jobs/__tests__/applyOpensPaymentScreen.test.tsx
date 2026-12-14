// @vitest-environment jsdom
// 14 Dec (owner): applying to a job as a signed-in reader who has not paid opens the payment screen, and that
// screen has to know which job to come back to. The old behaviour opened a modal that dead-ended on a link to
// /pricing, so a reader paid and then had to find the job again. This pins the destination and the ?next job.
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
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

const settle = () => waitFor(() => expect(screen.queryByText("Loading Positions...")).toBeNull(), { timeout: 10000 });

beforeEach(() => {
  resetHarness();
  installBrowserStandIns();
  localStorage.clear();
  sessionStorage.clear();
  h.user = { id: "user-free-1", email: "free@example.com" } as any; // signed in, not paid
  h.isPro = false;
  h.transport = async () => page([fixtureJob(1)], true);
});
afterEach(() => cleanup());

describe("a signed-in reader who has not paid taps Apply", () => {
  it("opens the payment screen with the job in its return path", async () => {
    render(<JobsPage />);
    await flush();
    await settle();

    const card = await screen.findByTestId("job-card", undefined, { timeout: 10000 });
    const apply = within(card).getAllByRole("button", { name: /apply/i })[0];
    await act(async () => {
      apply.click();
    });

    const pushed = h.router.push.mock.calls.map(([url]) => decodeURIComponent(String(url)));
    expect(pushed.some((url) => url.startsWith("/pricing?next=") && url.includes("/jobs?id=fx-1"))).toBe(true);
    // The job is not lost to a modal: nothing dead-ends the reader on the feed.
    expect(pushed.some((url) => url.startsWith("/login"))).toBe(false);
  });
});
