// @vitest-environment jsdom
// Blank window: with no card on screen, the feed could show a single line of loading status and nothing else.
// The continuation tail is now under cards only, a first page that delivered no rows starts no look-ahead, and
// the first-page skeleton stays up while a continuation that can still produce content is in flight.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { deferred, fixtureJob, flush, h, installBrowserStandIns, page, resetHarness } from "./jobsHarness";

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

const USER = { id: "blank-window-user", email: "fixture@example.invalid" };
const skeletons = () => screen.queryByTestId("jobs-skeleton-list");
const cardIds = () => screen.queryAllByTestId("job-card").map((c) => c.getAttribute("data-job-id"));
const loadingLine = () => screen.queryByText("Loading Positions...");
const emptyState = () => screen.queryByText(/^No positions/i);
/** A job the #44 policy hides: Pro feed, no logo source at all. */
const hiddenJob = (i: number) => fixtureJob(i, { companyDomain: null, applyUrl: "" });

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  localStorage.clear();
  h.user = USER;
  h.isPro = true;
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/jobs");
});

describe("the feed with nothing on screen", () => {
  it("keeps the skeleton up while a hidden page still has a page behind it", async () => {
    const page2 = deferred<any>();
    h.transport = async (opts: any) => {
      const pg = Number(opts?.page ?? 1);
      if (pg === 1) return page([hiddenJob(1), hiddenJob(2)], true, 4);
      return page2.promise;
    };
    render(<JobsPage />);
    await flush();

    expect(cardIds()).toEqual([]);
    // The column is not empty and does not read as "nothing here": it is loading.
    expect(skeletons()).not.toBeNull();
    expect(loadingLine()).toBeNull();
    expect(emptyState()).toBeNull();

    await act(async () => {
      page2.resolve(page([fixtureJob(3), fixtureJob(4)], false, 4));
    });
    await flush();

    expect(skeletons()).toBeNull();
    expect(cardIds()).toEqual(["fx-3", "fx-4"]);
  });

  it("keeps the Retry recovery under an empty page when the continuation fails", async () => {
    const page2 = deferred<any>();
    h.transport = async (opts: any) => {
      const pg = Number(opts?.page ?? 1);
      if (pg === 1) return page([hiddenJob(1), hiddenJob(2)], true, 4);
      return page2.promise;
    };
    render(<JobsPage />);
    await flush();

    await act(async () => {
      page2.reject(new Error("continuation cut"));
    });
    await flush();

    expect(skeletons()).toBeNull();
    expect(screen.getByText(/Couldn't load more jobs/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Retry$/ })).toBeTruthy();
  });

  it("still shows the loading line under the cards it belongs to", async () => {
    const page2 = deferred<any>();
    h.transport = async (opts: any) => {
      const pg = Number(opts?.page ?? 1);
      if (pg === 1) return page([fixtureJob(1), fixtureJob(2)], true, 4);
      return page2.promise;
    };
    render(<JobsPage />);
    await flush();

    expect(cardIds()).toEqual(["fx-1", "fx-2"]);
    expect(loadingLine()).not.toBeNull();
    expect(skeletons()).toBeNull();

    await act(async () => {
      page2.resolve(page([fixtureJob(3)], false, 4));
    });
    await flush();
    expect(cardIds()).toEqual(["fx-1", "fx-2", "fx-3"]);
  });
});
