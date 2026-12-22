// @vitest-environment jsdom
// The empty state's button carries two labels. Each must do exactly what it says: "Reset active filters" clears
// the session's filters and leaves the saved (onboarding) preferences alone; only "Clear saved preferences"
// dismisses them. Before the split both labels called the same handler, so widening a search also silently threw
// away the saved country and job type - invisible in a single session, because the dismissal is state only and a
// reload brought the saved values back.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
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

const PREFS = { countryCode: "IN", employmentTypes: ["full-time"], workModels: ["remote"] };

async function mount(url: string) {
  window.history.replaceState(null, "", url);
  render(<JobsPage />);
  await act(async () => { await flush(); });
  await act(async () => { await flush(); });
}

const panel = () => {
  // Located by test id, not by heading text: the heading reads "Ranked by your saved preferences" when the panel
  // holds only saved priorities, so the text is not a stable way to find it.
  const section = document.querySelector('[data-testid="current-filter-summary"]');
  if (!section) throw new Error("Current filters panel not found");
  return within(section as HTMLElement);
};

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  h.desktop = true;
  localStorage.clear();
  sessionStorage.clear();
  h.user = { id: "reset-labels-user", email: "fixture@example.invalid" };
  h.prefs = PREFS;
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/jobs");
});

describe("the empty state's reset button does what its label says", () => {
  it("saved narrowing alone: the label is 'Clear saved preferences' and it does clear them", async () => {
    let empty = true;
    h.transport = async () => (empty ? page([], false, 0) : page([fixtureJob(1)], false, 1));
    await mount("/jobs");

    expect(screen.getByText("No positions match your saved preferences")).toBeTruthy();
    const clear = screen.getByRole("button", { name: "Clear saved preferences" });

    empty = false;
    fireEvent.click(clear);
    await act(async () => { await flush(); });
    await act(async () => { await flush(); });

    expect(screen.queryByText("Country (saved)")).toBeNull();
    expect(screen.getAllByTestId("job-card")).toHaveLength(1);
  });

  it("a session filter with saved narrowing behind it: 'Reset active filters' keeps the saved preferences", async () => {
    h.transport = async () => page([], false, 0);
    await mount("/jobs?workModel=hybrid");

    expect(screen.getByText("No positions match your active filters")).toBeTruthy();
    const reset = screen.getByRole("button", { name: "Reset active filters" });
    fireEvent.click(reset);
    await act(async () => { await flush(); });

    // The session filter is gone; the saved country and job type are still there, still labelled as saved.
    expect(panel().getByText("Country (saved)")).toBeTruthy();
    expect(panel().getByText("Job type (saved)")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Work model: Hybrid" })).toBeNull();
  });
});
