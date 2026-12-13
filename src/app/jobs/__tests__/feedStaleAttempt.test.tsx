// @vitest-environment jsdom
// Two first-page attempts can be in flight at once: a preferences change re-keys the feed while the first
// request is still open. Only the newest attempt may write feed state. A superseded attempt that fails late
// used to be able to paint the degraded block ("Couldn't load jobs") over rows a newer attempt had already
// rendered, which reads to the user as a broken site after a successful response (owner screenshot 11 Dec).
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
// The page draws the list for both viewports, so count distinct cards rather than heading nodes.
const titles = () =>
  new Set(
    screen.queryAllByRole("heading", { level: 2 }).map((el) => el.textContent?.trim()).filter((t) => t?.startsWith("Fixture Analyst"))
  );

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/jobs");
});

describe("a superseded first-page attempt", () => {
  it("cannot paint the degraded block over rows a newer attempt rendered", async () => {
    h.user = USER;
    h.prefs = { updatedAt: "2026-01-01T00:00:00.000Z" } as any;
    const superseded = deferred<GetJobsResult>();
    let call = 0;
    h.transport = async () => {
      call += 1;
      // Attempt 1 stays open; attempt 2 answers with a full page.
      return call === 1 ? superseded.promise : page(jobs(range(1, 25)), false);
    };

    window.history.replaceState(null, "", "/jobs");
    render(<JobsPage />);
    await waitFor(() => expect(h.calls.length).toBe(1));

    // A preferences change re-keys the feed, so attempt 2 starts while attempt 1 is still in flight.
    h.prefs = { updatedAt: "2026-01-02T00:00:00.000Z" } as any;
    await act(async () => {
      window.dispatchEvent(new Event("careermonke_preferences_updated"));
    });
    await waitFor(() => expect(h.calls.length).toBe(2));
    await flush();
    expect(titles().size).toBe(25);

    // The superseded attempt now fails late. Its failure is not news: the newest attempt already answered.
    await act(async () => {
      superseded.resolve({ jobs: [], totalCount: null, nextCursor: null, hasNextPage: false, isDegraded: true, error: "degraded" });
    });
    await flush();

    expect(screen.queryByTestId("search-degraded-state")).toBeNull();
    expect(screen.queryByText(/Couldn't load jobs/)).toBeNull();
    expect(titles().size).toBe(25);
  });
});
