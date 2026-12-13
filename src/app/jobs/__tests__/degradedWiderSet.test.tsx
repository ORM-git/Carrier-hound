// @vitest-environment jsdom
// Owner, 13 Dec, measured live: with an excluded skill on an onboarded profile the route's pool ran long, the cheap
// fallback served rows, the profile gate rejected all of them, and the page painted "Couldn't load jobs" over a list
// that existed. The route now ships those rows. This pins the page half: rows in hand render, with one line saying
// the set is wider than the filters, and the failure block is kept for a degraded answer that carries nothing.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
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

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  localStorage.clear();
  window.history.replaceState(null, "", "/jobs");
  h.user = { id: "fx-pro", email: "pro@example.invalid" };
  h.isPro = true;
});
afterEach(() => {
  cleanup();
});

describe("a degraded feed answer that carries rows", () => {
  it("renders the rows and says the set is wider than the filters", async () => {
    h.transport = async () => ({ ...page([fixtureJob(1), fixtureJob(2)], false, 2), widerSet: true });
    render(<JobsPage />);
    await flush();

    const marker = await screen.findByTestId("feed-degraded-wider");
    expect(marker.textContent).toMatch(/wider than your filters/i);
    // The rows are on screen, and the failure block is not.
    await waitFor(() => expect(document.querySelectorAll("[data-job-id]").length).toBeGreaterThan(0));
    expect(screen.queryByTestId("search-degraded-state")).toBeNull();
    expect(document.body.textContent).not.toContain("Couldn't load jobs");
  });

  it("still shows the failure block when the degraded answer carried no rows", async () => {
    h.transport = async () => ({
      jobs: [],
      totalCount: null,
      nextCursor: null,
      hasNextPage: false,
      isDegraded: true,
      error: "degraded",
    });
    render(<JobsPage />);
    await flush();

    await waitFor(() => expect(screen.getByTestId("search-degraded-state")).toBeTruthy());
    expect(screen.queryByTestId("feed-degraded-wider")).toBeNull();
  });

  // Owner decision, 12 Dec: a card never prints a number the sort did not use. A wider-than-filters answer is ranked
  // with no profile at all, so a row's number there is the display floor (MATCH_SCORE_FLOOR = 50) over a zero-relevance
  // score. Measured live 13 Dec: a pool-timeout answer carried AECOM 50.00, Microsoft 50.00 and Sonicwall 50.00 beside
  // normal 78.x values, while a clean answer carried none. Printing that 50 reads as a genuine half-match.
  it("prints no score for rows from a wider-than-filters answer", async () => {
    h.transport = async () => ({
      ...page([fixtureJob(1, { matchScore: 50 } as never), fixtureJob(2, { matchScore: 50 } as never)], false, 2),
      widerSet: true,
    });
    render(<JobsPage />);
    await flush();

    await waitFor(() => expect(document.querySelectorAll("[data-job-id]").length).toBeGreaterThan(0));
    // The floor number is not on screen, and neither is the add-a-resume prompt that would promise it a resume can change
    // a pool that was never ranked against the reader.
    expect(document.body.textContent).not.toMatch(/50\s*%/);
    expect(document.body.textContent).not.toMatch(/MATCH/);
    expect(screen.queryByTestId("card-score-unavailable")).toBeNull();
    expect(document.body.textContent).not.toContain("Scored on your preferences");
  });

  // The other half of the same proof: the suppression must be scoped to the wider answer. Without this, a change that
  // hid every score everywhere would pass the test above.
  it("still prints the score for the same rows on a clean answer", async () => {
    h.transport = async () => page([fixtureJob(1, { matchScore: 50 } as never), fixtureJob(2, { matchScore: 50 } as never)], false, 2);
    render(<JobsPage />);
    await flush();

    await waitFor(() => expect(document.querySelectorAll("[data-job-id]").length).toBeGreaterThan(0));
    expect(document.body.textContent).toMatch(/MATCH/);
    expect(screen.queryByTestId("feed-degraded-wider")).toBeNull();
  });
});
