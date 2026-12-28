// @vitest-environment jsdom
/**
 * Row 290: "Clear all" on the Active strip cleared the live floor and left the saved one, so the chip and salaryMin
 * disappeared, the reader believed the floor was gone, and the next load re-applied the saved floor.
 *
 * A saved value the control claiming to clear it does not clear is the same family as rows 120, 121 and 205. The cell
 * watches the save path: Clear all must persist the cleared floor, and a suggested search must not.
 */
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { fixtureJob, flush, h, installBrowserStandIns, resetHarness } from "./jobsHarness";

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

async function mount(url: string) {
  window.history.replaceState(null, "", url);
  const view = render(<JobsPage />);
  await act(async () => { await flush(); });
  return view;
}

beforeEach(() => {
  installBrowserStandIns();
  resetHarness();
  floor.save.mockClear();
  h.user = { id: "u-1", email: "reader@example.com" } as any;
  h.prefs = { countryCode: "IN", minSalary: 1_200_000, salaryCurrency: "INR" } as any;
  h.transport = async () => ({ jobs: [fixtureJob(1, { type: "full-time" })], totalCount: 1, hasNextPage: false, nextCursor: null });
});
afterEach(cleanup);

describe("Clear all clears the saved salary floor too", () => {
  it("persists the cleared floor when the reader clears every filter", async () => {
    await mount("/jobs?salaryMin=1200000");
    const clearAll = screen.getAllByText(/^Clear all/i)[0];
    await act(async () => { fireEvent.click(clearAll); await flush(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(floor.save).toHaveBeenCalled();
    const last = floor.save.mock.calls[floor.save.mock.calls.length - 1][0];
    expect(last.rawMin).toBe("");
  });

  it("persists the cleared floor from Clear saved preferences as well", async () => {
    // The empty state's other button: with nothing on screen but a saved narrowing, it dismisses the saved chips.
    // The floor is saved too, so it has to go with them or the next load re-applies it.
    h.transport = async () => ({ jobs: [], totalCount: 0, hasNextPage: false, nextCursor: null });
    // No saved floor in this state on purpose: a saved floor counts as an active filter, which swaps this button for
    // "Clear all" (covered above). What is pinned here is that the saved-preferences button also writes the floor.
    h.prefs = { countryCode: "IN", employmentTypes: ["full-time"] } as any;
    await mount("/jobs");
    const clearSaved = screen.getByText(/^Clear saved preferences/i);
    await act(async () => { fireEvent.click(clearSaved); await flush(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(floor.save).toHaveBeenCalled();
    const last = floor.save.mock.calls[floor.save.mock.calls.length - 1][0];
    expect(last.rawMin).toBe("");
  });
});
