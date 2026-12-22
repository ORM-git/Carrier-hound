// @vitest-environment jsdom
// Three surfaces that disagreed with the state they describe:
//  - the Current filters panel said "No filters applied" while a salary filter was active (row 19)
//  - the Active strip showed no chip for the search keyword the box and the panel both showed (row 20)
// Row 25 is not fixed here: the guest card's "Scored on your preferences." panel is owner-approved copy
// and scripts/test-jobs-match-percentage.ts enforces it, so replacing it is the owner's call, not ours.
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

const JOBS = [fixtureJob(1, { type: "full-time", remote: true, location: "Remote" })];

async function mount(url: string) {
  window.history.replaceState(null, "", url);
  const view = render(<JobsPage />);
  await act(async () => { await flush(); });
  return view;
}

const panel = () => {
  // Located by test id, not by heading text: the heading now reads "Ranked by your saved preferences" when the
  // panel holds only saved priorities, so the text is not a stable way to find it.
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
  h.user = null;
  h.prefs = null;
  h.transport = async () => page(JOBS, false, JOBS.length);
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/jobs");
});

describe("the feed's surfaces agree with the filter state", () => {
  it("the panel lists the salary filter instead of claiming no filters are applied", async () => {
    await mount("/jobs?salaryMin=100000");
    const p = panel();
    expect(p.queryByText(/No filters applied/)).toBeNull();
    expect(p.getByText("Salary")).toBeTruthy();
    // Same label the filter bar renders for the same value: one formatter, so the two cannot drift. The currency is
    // INR now, because the floor resolves its country through the feed's resolver and this reader names no country
    // (20 Dec 2026; before that the same value read as dollars). The subject of this cell is unchanged - the panel and
    // the served page agree about the floor - only the currency the formatter is given.
    expect(p.getByText("₹1L+/year")).toBeTruthy();
  });

  it("the panel lists the experience filter", async () => {
    await mount("/jobs?experience=senior");
    const p = panel();
    expect(p.queryByText(/No filters applied/)).toBeNull();
    expect(p.getByText("Experience")).toBeTruthy();
  });

  it("the panel lists the source filter", async () => {
    await mount("/jobs?sourceType=direct");
    const p = panel();
    expect(p.queryByText(/No filters applied/)).toBeNull();
    expect(p.getByText("Source")).toBeTruthy();
  });

  it("the panel lists the hidden-jobs state for a Pro reader, whose hidden view is the one that opens", async () => {
    h.isPro = true;
    await mount("/jobs?hidden=true");
    const p = panel();
    expect(p.queryByText(/No filters applied/)).toBeNull();
    expect(p.getByText("Hidden jobs")).toBeTruthy();
    expect(p.getByText("Shown")).toBeTruthy();
  });

  // Owner, 13 Dec: the hidden view is Pro-only, so for a Free reader the URL applies nothing. The panel must then show
  // no rows and, since the "No filters applied" line is gone, must not claim anything either - a panel that says
  // "Showing all listings" beside a list narrowed by entitlement is the same lie as a fake number.
  it("a Free reader at ?hidden=true gets an empty panel, not a claim about their filters", async () => {
    h.isPro = false;
    h.proDefinitive = true;
    await mount("/jobs?hidden=true");
    const p = panel();
    expect(p.queryByText("Hidden jobs")).toBeNull();
    expect(p.queryByText(/No filters applied/)).toBeNull();
    expect(p.queryByText(/Showing all listings/)).toBeNull();
  });

  it("the Active strip carries a chip for the search keyword", async () => {
    await mount("/jobs?search=engineer");
    const strip = screen.getByTestId("active-filters-strip");
    expect(within(strip).getByText("Search: engineer")).toBeTruthy();
    const remove = within(strip).getByRole("button", { name: /Remove search keyword engineer/ });
    fireEvent.click(remove);
    await act(async () => { await flush(); });
    // Clearing the only active filter removes the strip itself, so assert the chip is gone either way.
    const after = screen.queryByTestId("active-filters-strip");
    expect(after === null || within(after).queryByText(/Search: engineer/) === null).toBe(true);
  });


});
