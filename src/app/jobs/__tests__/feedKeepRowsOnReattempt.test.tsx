// @vitest-environment jsdom
// QA live, 11 Dec: the list already showed its rows when a continuation was cut, and the feed flipped back to
// the skeleton list, then repainted the rows. Rows in hand are the answer until a better one arrives: a
// re-attempt for the query the reader is looking at (a preferences or candidate version landing late) keeps
// them on screen, and a failed re-attempt keeps them and stops instead of painting "Couldn't load jobs" over
// them. Skeletons and the block are for a query with nothing to show.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import type { GetJobsResult } from "@/lib/jobs/service";
import { deferred, fixtureJob, flush, h, installBrowserStandIns, page, range, resetHarness } from "./jobsHarness";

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

const USER = { id: "fx-user", email: "fixture@example.invalid" };
const jobs = (ids: number[]) => ids.map((i) => fixtureJob(i));
const titles = () =>
  new Set(
    screen.queryAllByRole("heading", { level: 2 }).map((el) => el.textContent?.trim()).filter((t) => t?.startsWith("Fixture Analyst"))
  );
const skeletons = () => screen.queryByTestId("jobs-skeleton-list");

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/jobs");
});

/** Land the first page, then re-key the feed the way a late preferences version does. */
async function firstPageThenReattempt(second: Promise<GetJobsResult>) {
  h.user = USER;
  h.prefs = { updatedAt: "2026-01-01T00:00:00.000Z" } as any;
  let call = 0;
  h.transport = async () => {
    call += 1;
    return call === 1 ? page(jobs(range(1, 25)), false) : second;
  };

  window.history.replaceState(null, "", "/jobs");
  render(<JobsPage />);
  await waitFor(() => expect(h.calls.length).toBe(1));
  await flush();
  expect(titles().size).toBe(25);
  expect(skeletons()).toBeNull();

  h.prefs = { updatedAt: "2026-01-02T00:00:00.000Z" } as any;
  await act(async () => {
    window.dispatchEvent(new Event("careermonke_preferences_updated"));
  });
  await waitFor(() => expect(h.calls.length).toBe(2));
  await flush();
}

describe("a re-attempt for the query already on screen", () => {
  it("keeps the rows instead of blanking them to skeletons while it runs", async () => {
    const second = deferred<GetJobsResult>();
    await firstPageThenReattempt(second.promise);

    expect(skeletons()).toBeNull();
    expect(titles().size).toBe(25);

    // The new answer is still the answer: it replaces the rows when it lands.
    await act(async () => {
      second.resolve(page(jobs(range(26, 50)), false));
    });
    await flush();
    expect(skeletons()).toBeNull();
    expect(titles().size).toBe(25);
    expect(titles().has("Fixture Analyst 26")).toBe(true);
    expect(titles().has("Fixture Analyst 1")).toBe(false);
  });

  it("keeps the rows and stops when it fails, instead of painting the block over them", async () => {
    const second = deferred<GetJobsResult>();
    await firstPageThenReattempt(second.promise);

    // Both the personalized attempt and its plain fallback fail.
    await act(async () => {
      second.reject(new Error("continuation cut"));
    });
    await flush();

    expect(screen.queryByTestId("search-degraded-state")).toBeNull();
    expect(screen.queryByText(/Couldn't load jobs/)).toBeNull();
    expect(skeletons()).toBeNull();
    expect(titles().size).toBe(25);
  });
});

// QA, 12 Dec: the search route answers 503 when its own server-side retry is already spent, and the client re-requests
// only the kind of 503 that says it is worth retrying. Two things must hold: a feed that already has cards keeps
// them and recovers, and a feed with nothing to show still says so.
describe("a 503 from the search route", () => {
  it("keeps a feed that already has cards and recovers when the next answer is good", async () => {
    const second = deferred<GetJobsResult>();
    await firstPageThenReattempt(second.promise);

    await act(async () => {
      second.resolve({
        jobs: [],
        totalCount: null,
        nextCursor: null,
        hasNextPage: false,
        isDegraded: true,
        error: "degraded",
      } as GetJobsResult);
    });
    await flush();

    // The cards survive the failure, and the block never replaces them.
    expect(screen.queryByText(/Couldn't load jobs/)).toBeNull();
    expect(screen.queryByTestId("search-degraded-state")).toBeNull();
    expect(skeletons()).toBeNull();
    expect(titles().size).toBe(25);

    // Retry recovers: the good answer replaces the rows.
    h.transport = async () => page(jobs(range(26, 50)), false);
    h.prefs = { updatedAt: "2026-01-03T00:00:00.000Z" } as any;
    await act(async () => {
      window.dispatchEvent(new Event("careermonke_preferences_updated"));
    });
    await flush();
    await waitFor(() => expect(titles().has("Fixture Analyst 26")).toBe(true));
    expect(screen.queryByText(/Couldn't load jobs/)).toBeNull();
  });

  it("still degrades when there is nothing on screen to keep", async () => {
    h.user = USER;
    h.prefs = { updatedAt: "2026-01-01T00:00:00.000Z" } as any;
    h.transport = async () =>
      ({ jobs: [], totalCount: null, nextCursor: null, hasNextPage: false, isDegraded: true, error: "degraded" }) as GetJobsResult;

    window.history.replaceState(null, "", "/jobs");
    render(<JobsPage />);
    await flush();

    expect(screen.getByText(/Couldn't load jobs/)).toBeTruthy();
    expect(titles().size).toBe(0);
  });
});
