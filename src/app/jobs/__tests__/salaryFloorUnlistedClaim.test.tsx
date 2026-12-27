// @vitest-environment jsdom
// A salary floor keeps rows whose salary is unknown, and those rows print "Unlisted" (owner decision, 14 Dec, pinned
// at the surface in salaryFloorKeepsUnknown.test.tsx). The exhaustion line under the feed then has to stop and think:
// "There are no more jobs at or above your salary floor" sits directly under the cards, so it reads as a claim about
// them, and it is false over a row that carries no salary to compare against.
//
// Measured on a Pro feed, 19 Dec: Country IN, full-time, search "AECOM", past 24 hours, Min Salary $250k+, fifteen
// cards all reading "Unlisted" with that line under the last one. The line now says what is true of those rows
// instead. The other direction is pinned too, because the cheap way to pass this is to delete the line: a page whose
// rows all carry a salary still gets it.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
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

const EXHAUSTED = "There are no more jobs at or above your salary floor.";
const UNLISTED = "Some jobs here don't list a salary, so they can't be measured against your floor.";
const SHOWING = "Showing jobs below your salary floor, as you asked.";

async function mount(url: string) {
  window.history.replaceState(null, "", url);
  render(<JobsPage />);
  await act(async () => { await flush(); });
  await act(async () => { await flush(); });
}

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  h.desktop = true;
  localStorage.clear();
  sessionStorage.clear();
  h.user = { id: "floor-claim-user", email: "fixture@example.invalid" };
  h.isPro = true;
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/jobs");
});

describe("the floor's exhaustion line over rows that have no salary", () => {
  it("does not claim the floor is exhausted above a page of Unlisted rows", async () => {
    h.transport = async () => ({
      ...page([fixtureJob(1, { salary: undefined }), fixtureJob(2, { salary: "" })], false, 2),
      belowFloorAvailable: true,
    });
    await mount("/jobs?salaryMin=250000&countryCode=IN");

    expect(screen.getAllByTestId("job-card")[0].textContent).toContain("Unlisted");
    expect(screen.queryByText(EXHAUSTED)).toBeNull();
    expect(screen.getByText(UNLISTED)).toBeTruthy();
    // The control that widens the floor is still offered: the reader's next move does not depend on the sentence.
    expect(screen.getByRole("button", { name: "Show jobs below my floor" })).toBeTruthy();
  });

  it("still says the floor is exhausted when every row above it carries a salary", async () => {
    h.transport = async () => ({
      ...page([fixtureJob(1, { salary: "₹12L - ₹18L" }), fixtureJob(2, { salary: "$140k - $170k" })], false, 2),
      belowFloorAvailable: true,
    });
    await mount("/jobs?salaryMin=250000&countryCode=IN");

    expect(screen.getByText(EXHAUSTED)).toBeTruthy();
    expect(screen.queryByText(UNLISTED)).toBeNull();
  });

  it("prints neither line when the server did not report a floor to lift", async () => {
    h.transport = async () => page([fixtureJob(1, { salary: undefined })], false, 1);
    await mount("/jobs?salaryMin=250000&countryCode=IN");

    expect(screen.queryByText(EXHAUSTED)).toBeNull();
    expect(screen.queryByText(UNLISTED)).toBeNull();
    expect(screen.queryByRole("button", { name: "Show jobs below my floor" })).toBeNull();
  });

  it("keeps the line when a row's pay is withheld rather than unlisted", async () => {
    // comp_masked is the server saying it withheld the value: the card shows the locked placeholder, not "Unlisted",
    // so nothing above the line claims the job has no salary. Only a row the reader can see, and which prints
    // Unlisted, makes the exhaustion line false.
    h.transport = async () => ({
      ...page([fixtureJob(1, { salary: "", comp_masked: true }), fixtureJob(2, { salary: "₹12L - ₹18L" })], false, 2),
      belowFloorAvailable: true,
    });
    await mount("/jobs?salaryMin=250000&countryCode=IN");

    expect(screen.getByText(EXHAUSTED)).toBeTruthy();
    expect(screen.queryByText(UNLISTED)).toBeNull();
  });

  it("survives a malformed row instead of taking the page with it", async () => {
    // The claim is computed over every displayed row, outside FeedRowBoundary. Reading the row through jobFacts(job)
    // runs the card's six-fact derivation there, and a row whose title is not a string throws inside it - which is the
    // whole page, not one card (jobsMalformedRowNoErrorPage.test.tsx). This pins that the claim reads the row's salary
    // field only, and reads it defensively: a numeric salary is a row that has one, and it must not throw either.
    h.transport = async () => ({
      ...page([fixtureJob(1, { title: 12345 as unknown as string, salary: 42000 as unknown as string })], false, 1),
      belowFloorAvailable: true,
    });
    await mount("/jobs?salaryMin=250000&countryCode=IN");

    // The row carries a salary, so the floor's own line is allowed over it. What is under test is that reading the row
    // does not throw on the way there.
    expect(screen.getByText(EXHAUSTED)).toBeTruthy();
    expect(screen.queryByText(UNLISTED)).toBeNull();
  });

  it("does not say the widening worked when the rows above it are Unlisted", async () => {
    // The widened request comes back with the same Unlisted rows (19 Dec: the set did not change, because the floor was
    // never filtering them), so "Showing jobs below your salary floor, as you asked" is the same false claim one tap
    // later. Any row that prints Unlisted, and neither sentence appears.
    const rows = [fixtureJob(1, { salary: undefined }), fixtureJob(2, { salary: "" })];
    h.transport = async () => ({ ...page(rows, false, 2), belowFloorAvailable: true });
    await mount("/jobs?salaryMin=250000&countryCode=IN");

    await act(async () => { screen.getByRole("button", { name: "Show jobs below my floor" }).click(); });
    await act(async () => { await flush(); });
    await act(async () => { await flush(); });

    expect(screen.queryByText(SHOWING)).toBeNull();
    expect(screen.queryByText(UNLISTED)).toBeNull();
  });

  it("says the widening worked when the rows above it all carry a salary", async () => {
    const rows = [fixtureJob(1, { salary: "₹12L - ₹18L" }), fixtureJob(2, { salary: "$140k - $170k" })];
    h.transport = async () => ({ ...page(rows, false, 2), belowFloorAvailable: true });
    await mount("/jobs?salaryMin=250000&countryCode=IN");

    await act(async () => { screen.getByRole("button", { name: "Show jobs below my floor" }).click(); });
    await act(async () => { await flush(); });
    await act(async () => { await flush(); });

    expect(screen.getByText(SHOWING)).toBeTruthy();
  });
});
