// @vitest-environment jsdom
// 17 Dec: a column with zero rows could show nothing at all. The empty state was suppressed while a continuation was
// in flight, on the reasoning that the tail would speak instead - but the tail renders under cards, so with no cards
// and a continuation in flight there was no sentence and no control. And a degraded answer rendered only its failure
// sentence, so "we could not read your city" could read as "your city has no jobs".
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { flush, h, installBrowserStandIns, resetHarness } from "./jobsHarness";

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

const USER = { id: "zero-row-user", email: "fixture@example.invalid" };

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  localStorage.clear();
  window.history.replaceState(null, "", "/jobs?location=San%20Francisco&country=US");
  h.user = USER;
  h.isPro = false;
});
afterEach(() => cleanup());

describe("a column with zero rows always says something", () => {
  it("renders the sentence and the Reset while a continuation is still in flight", async () => {
    let calls = 0;
    h.transport = async () => {
      calls++;
      // Page 1 says there is more; the continuation never settles, so the column stays empty while it runs.
      if (calls === 1) return { jobs: [], totalCount: null, nextCursor: "cursor-1", hasNextPage: true };
      return new Promise<any>(() => {});
    };
    render(<JobsPage />);
    await flush();
    await flush();

    await waitFor(() => expect(screen.queryByText(/No positions match your active filters/)).toBeTruthy(), { timeout: 8000 });
    // The sentence names the city, and the way out is on screen.
    expect(screen.getByText(/Try adjusting your location \(San Francisco\)/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Reset active filters/ })).not.toBeNull();
    // A continuation is not a first page: the skeleton does not stand in for the empty column.
    expect(screen.queryByTestId("jobs-skeleton-list")).toBeNull();
  }, 20000);

  it("leaves a failed continuation to its Retry, and does not claim the filters matched nothing", async () => {
    // A load that failed is the reason there are no rows. "No positions match your active filters" would be false
    // there, so the empty state stays off and the tail's recovery is the only thing on screen - the suppression that
    // remains, now scoped to the states where the tail actually renders.
    let calls = 0;
    h.transport = async () => {
      calls++;
      if (calls === 1) return { jobs: [], totalCount: null, nextCursor: "cursor-1", hasNextPage: true };
      throw new Error("continuation failed");
    };
    render(<JobsPage />);
    await flush();
    await flush();

    await waitFor(() => expect(screen.queryByRole("button", { name: /Retry/ })).not.toBeNull(), { timeout: 8000 });
    expect(screen.queryByText(/No positions match your active filters/)).toBeNull();
  }, 20000);

  it("names the deadline on a 503 that carried one, and offers the Retry instead of the empty banner", async () => {
    // 24 Dec 2026, live Pro session: /api/jobs/recommended answered 503 with `degraded: "deadline-empty"` and zero rows
    // at 10,067ms, and the identical request 25 seconds later answered 200 with 25 rows at 3,539ms. The answer the page
    // receives now carries that name, so the card can say the true thing - this filter set is too slow right now - and
    // keep the Retry, because unlike a spent pool budget this one clears by itself.
    h.transport = async () => ({
      jobs: [],
      totalCount: null,
      nextCursor: null,
      hasNextPage: false,
      isDegraded: true,
      error: "degraded",
      degradedReason: "deadline-empty",
    });
    render(<JobsPage />);
    await flush();

    await waitFor(() => expect(screen.queryByTestId("search-degraded-state")).toBeTruthy(), { timeout: 8000 });
    // The sentence names the wait, not the data.
    expect(screen.getByTestId("feed-failure-copy").textContent || "").toContain("taking too long to search");
    // The way out is on screen: a retry, because this answer clears by itself.
    expect(screen.queryByRole("button", { name: /Retry/ })).not.toBeNull();
    // And the negative assertion: a failed read must never read as a filter set that matched nothing.
    expect(screen.queryByText(/No positions match your active filters/)).toBeNull();
  }, 20000);

  it("says what the filters are beside the degraded statement, never instead of it", async () => {
    h.transport = async () => ({
      jobs: [],
      totalCount: null,
      nextCursor: null,
      hasNextPage: false,
      isDegraded: true,
      error: "degraded",
      degradedReason: "pool-timeout-empty",
    });
    render(<JobsPage />);
    await flush();

    await waitFor(() => expect(screen.queryByTestId("search-degraded-state")).toBeTruthy(), { timeout: 8000 });
    // The failure is stated as a failure...
    expect(screen.getByTestId("feed-failure-copy").textContent || "").toContain("taking too long to search");
    // ...and the filters are named beside it, so a degraded read is never dressed as "your city has no jobs".
    const advice = screen.getByTestId("feed-degraded-advice");
    expect(advice.textContent || "").toContain("location (San Francisco)");
    expect(advice.textContent || "").not.toMatch(/no jobs|no positions/i);
  }, 20000);
});
