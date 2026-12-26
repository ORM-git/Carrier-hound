// @vitest-environment jsdom
/**
 * Row 290, the third button. The empty state's own "Reset active filters" called the session reset directly, so with a
 * saved salary floor on the reader's account - which is itself an active filter, and is why this state says "match your
 * active filters" at all - the click cleared the live floor and left the saved one to re-apply on the next load. Same
 * lie as Clear all and Clear saved preferences, in the place a reader with no results actually reaches.
 *
 * The row 290 cells did not enter this state on purpose (a saved floor swaps the other button's label), so nothing
 * caught it. This one enters it.
 */
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { flush, h, installBrowserStandIns, resetHarness } from "./jobsHarness";

const floor = vi.hoisted(() => ({ save: vi.fn() }));
vi.mock("@/lib/jobs/salaryFloorSave", async () => {
  const actual = await vi.importActual<typeof import("@/lib/jobs/salaryFloorSave")>("@/lib/jobs/salaryFloorSave");
  return { ...actual, saveSalaryFloorLater: floor.save };
});
vi.mock("@/lib/jobs/useRequiredYearsCapability", () => ({ useRequiredYearsCapability: () => ({
  ready: null, checking: false, capabilities: { industryFilter: true, companyTypeFilter: true }, refresh: vi.fn(async () => true),
}) }));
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

beforeEach(() => {
  installBrowserStandIns();
  resetHarness();
  floor.save.mockClear();
  h.user = { id: "u-1", email: "reader@example.com" } as any;
  h.prefs = { minSalary: 1_200_000, salaryCurrency: "INR" } as any;
  // No rows: the reader is looking at the empty state, which is where this button lives.
  h.transport = async () => ({ jobs: [], totalCount: 0, hasNextPage: false, nextCursor: null });
});
afterEach(cleanup);

describe("the empty state's Reset active filters", () => {
  it("clears the saved salary floor as well as the live one", async () => {
    window.history.replaceState(null, "", "/jobs?salaryMin=1200000");
    render(<JobsPage />);
    await act(async () => { await flush(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });

    const all = screen.getAllByText(/^Reset active filters$/i);
    const reset = all[0];
    await act(async () => { fireEvent.click(reset); await flush(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });

    expect(floor.save).toHaveBeenCalled();
    const last = floor.save.mock.calls[floor.save.mock.calls.length - 1][0];
    expect(last.rawMin).toBe("");
  });
});
