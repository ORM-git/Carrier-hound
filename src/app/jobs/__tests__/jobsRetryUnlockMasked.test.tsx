// @vitest-environment jsdom
// 13 Dec: "Retry" on a locked detail read through the null-collapsing getLiveJobById, so a withheld answer came back
// as null and the handler ended the spinner without saying anything: the reader taps Retry and nothing happens. The
// handler now reads through the discriminated form and reports a withheld or absent answer with the message it already
// used for a failed unlock.
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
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

import { toast } from "react-toastify";
import JobsPage from "@/app/jobs/page";

const settle = () => waitFor(() => expect(screen.queryByText("Loading Positions...")).toBeNull(), { timeout: 10000 });

beforeEach(() => {
  resetHarness();
  installBrowserStandIns();
  localStorage.clear();
  sessionStorage.clear();
  h.isPro = true;
  h.transport = async () => page([fixtureJob(1), fixtureJob(2)], true);
});
afterEach(() => cleanup());

describe("a retry that unlocks nothing tells the reader", () => {
  it("withheld read: the retry reports failure instead of ending in silence", async () => {
    let reads = 0;
    // First read opens the detail with a locked row; the retry read is withheld by the server.
    h.byId = async () => (reads++ === 0 ? fixtureJob(1, { proUnlockError: { status: 403 } }) : null);
    h.byIdMasked = true;
    window.history.replaceState(null, "", "/jobs?id=fixture-job-1");
    render(<JobsPage />);
    await flush();
    await settle();

    const retry = await screen.findByTestId("pro-unlock-retry-btn", {}, { timeout: 10000 });
    await act(async () => {
      retry.click();
      await Promise.resolve();
    });
    await flush();

    expect(reads).toBeGreaterThan(1);
    expect(toast.error).toHaveBeenCalledWith("Retry failed. Details remain locked.");
    expect(toast.success).not.toHaveBeenCalled();
  });
});
