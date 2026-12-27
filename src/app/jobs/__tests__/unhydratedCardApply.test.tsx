// @vitest-environment jsdom
// An unhydrated Pro page (hydration missed its budget, or failed) carries no apply_url: that column lives only in
// PRO_HYDRATE_COLS. Serving the page instead of a 503 is only the right call if the card still gets the reader to
// the job, so the Apply button must open the detail route rather than being a button that does nothing.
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

const USER = { id: "unhydrated-user", email: "fixture@example.invalid" };

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  localStorage.clear();
  sessionStorage.clear();
  window.history.replaceState(null, "", "/jobs");
  h.user = USER;
  h.isPro = true;
  h.desktop = true;
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/jobs");
});

describe("a card served without Pro hydration", () => {
  it("has no apply destination on the row, and its Apply button still opens the job", async () => {
    const job = fixtureJob(1, { applyUrl: "" });
    h.transport = async () => page([job], false, 1);
    const byId = vi.fn(async () => job);
    h.byId = byId;

    render(<JobsPage />);
    await act(async () => { await flush(); });

    const card = screen.getAllByTestId("job-card")[0];
    expect(card).toBeTruthy();
    const apply = screen.getAllByRole("button", { name: "Apply" })[0];
    fireEvent.click(apply);
    await act(async () => { await flush(); });
    await act(async () => { await flush(); });

    // The card's Apply opens the detail route; the detail is what resolves the apply destination.
    expect(byId).toHaveBeenCalled();
    expect((byId.mock.calls[0] as unknown as [string, boolean])[0]).toBe("fx-1");
    expect(screen.queryAllByTestId("job-card")).toHaveLength(0);
  });
});
