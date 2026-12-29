// @vitest-environment jsdom
// The short-page sentence is a claim about the SERVER's answer, not about what the page did with it (30 Dec 2026).
//
// The comparison used to be `displayedJobs.length < FEED_PAGE_SIZE`, and `displayedJobs` is what survived the page's
// own filter pass and the append-time skip. So a full page of 25 rows that the page itself cut to 24 - one row older
// than the reader's own date window, one id it had already shown - printed "Search is slow right now, so this list
// stopped short of the jobs it should show" over a list nothing had shortened. A warning that is sometimes false is
// worse than no warning: the next real one gets ignored.
//
// What the cells pin: the count is the server's, so a full page that the page trims renders no short-page sentence;
// a genuinely short answer still says so; and a `tail-unavailable` answer still says so, because that one is the
// server's own statement and must keep speaking.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { fixtureJob, flush, h, installBrowserStandIns, page, range, resetHarness } from "./jobsHarness";

vi.mock("@/lib/jobs/service", async () => (await import("./jobsHarness")).jobsServiceMock());
vi.mock("@/lib/auth/session", async () => (await import("./jobsHarness")).sessionMock());
vi.mock("@/lib/billing/subscription", async () => (await import("./jobsHarness")).billingMock());
vi.mock("@/lib/tracker/storage", async () => (await import("./jobsHarness")).trackerMock());
vi.mock("@/lib/resume/storage", async () => (await import("./jobsHarness")).resumeStorageMock());
vi.mock("next/navigation", async () => (await import("./jobsHarness")).navigationMock());
vi.mock("@/lib/analytics/funnel", async () => (await import("./jobsHarness")).funnelMock());
vi.mock("@/lib/supabase/client", async () => (await import("./jobsHarness")).supabaseClientMock());
vi.mock("@/lib/resume/presence", async () => {
  const actual = await vi.importActual<typeof import("@/lib/resume/presence")>("@/lib/resume/presence");
  return { ...actual, fetchOnboardingResumePresence: async () => actual.NO_ONBOARDING_RESUME as never };
});
vi.mock("react-toastify", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn() }) }));

import JobsPage from "@/app/jobs/page";

const SHORT_PAGE = /stopped short of the jobs it should show/i;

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

describe("the short-page sentence counts what the server served", () => {
  it("does not call a full page short when the page's own date filter removes one row", async () => {
    // The reader's own window, as a cold load of the URL sets it. One served row is older than 24 hours, so the page
    // drops it after the server answered 25: 24 cards on screen from a full page.
    window.history.replaceState(null, "", "/jobs?datePosted=24h");
    const old = new Date(Date.now() - 10 * 24 * 3600_000).toISOString();
    // Hours 0-23, so every one of them is inside the reader's own 24-hour window. The first cut of this cell used
    // 1-24 and the 24th hour sits exactly on the cutoff, so the page dropped two rows and the count asserted the wrong
    // thing for the right reason.
    const rows = [...range(0, 23).map((i) => fixtureJob(i)), fixtureJob(99, { postedAt: old, date: old })];
    // The answer is windowed, which is what puts the notice on screen at all; it is not degraded, so the page keeps
    // applying the reader's own filters to the rows it was served.
    h.transport = async () => ({ ...page(rows, true, 100), windowedDays: 7 });

    render(<JobsPage />);
    await flush();

    // 24 cards on screen, from a 25-row answer: the page dropped the one row older than the reader's own window.
    await waitFor(() => expect(screen.getAllByTestId("job-card")).toHaveLength(24));
    // Nothing may claim the list stopped short: the server served a full page.
    expect(screen.queryByTestId("feed-degraded-short")).toBeNull();
    expect(screen.queryByText(SHORT_PAGE)).toBeNull();
  });

  it("still says the list is short when the server really served less than a page", async () => {
    window.history.replaceState(null, "", "/jobs?datePosted=24h");
    h.transport = async () => ({ ...page(range(1, 8).map((i) => fixtureJob(i)), false, 100), windowedDays: 7 });

    render(<JobsPage />);
    await flush();

    const line = await screen.findByTestId("feed-degraded-short");
    expect(line.textContent).toMatch(SHORT_PAGE);
  });

  it("still speaks when the server itself says the tail did not answer", async () => {
    // 25 rows and a promise of more, with the route's own marker on the answer. This is the shape the reader saw on
    // 30 Dec, and it must keep rendering the sentence: the server said it, so the page may repeat it.
    h.transport = async () => ({
      ...page(range(1, 25).map((i) => fixtureJob(i)), true, 100),
      isDegraded: true,
      widerSet: true,
      degradedReason: "tail-unavailable",
    });

    render(<JobsPage />);
    await flush();

    const line = await screen.findByTestId("feed-degraded-short");
    expect(line.textContent).toMatch(SHORT_PAGE);
  });
});
