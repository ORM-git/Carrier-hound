// @vitest-environment jsdom
// The feed can be left on skeletons with nothing behind it. Seen live 11 Dec: /jobs sat on the skeleton for 15s+
// with no card, no error card, no console error, and no page-1 request ever completing; the same browser loaded
// the feed normally after one filter click. A request that hangs never appears in resource timing, so the page
// looks exactly like a page that is still loading, and nothing else on the page bounds it - the gate deadlines in
// feedBootstrapGate.ts bound the reads that run BEFORE the request, not the request itself.
//
// The stall ceiling turns that state into the honest error card, which carries Retry. It sits above every slow but
// working load measured (10.4s and 22.0s on a signed-in profile, 11 Dec), so a slow page still gets to paint.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { fixtureJob, flush, h, installBrowserStandIns, page, range, resetHarness } from "./jobsHarness";
import { FEED_STALL_DEADLINE_MS } from "@/lib/jobs/feedBootstrapGate";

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

const USER = { id: "stall-user", email: "fixture@example.invalid" };

const skeletons = () => screen.queryByTestId("jobs-skeleton-list");
const degraded = () => screen.queryByTestId("search-degraded-state");
const cardIds = () => screen.queryAllByTestId("job-card").map((c) => c.getAttribute("data-job-id"));
const jobs = (ids: number[]) => ids.map((i) => fixtureJob(i));

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  localStorage.clear();
  window.history.replaceState(null, "", "/jobs");
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  window.history.replaceState(null, "", "/jobs");
});

describe("the feed with nothing on screen", () => {
  it("renders the error card instead of skeletons forever when the page-1 request never settles", async () => {
    vi.useFakeTimers();
    h.user = USER;
    h.isPro = true;
    // The live shape: the request goes out and never comes back, so nothing is rendered and nothing errors.
    h.transport = async () => new Promise(() => {});

    render(<JobsPage />);
    await flush();

    expect(h.calls.length).toBeGreaterThan(0);
    expect(skeletons()).not.toBeNull();
    expect(degraded()).toBeNull();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(FEED_STALL_DEADLINE_MS + 100);
    });
    await flush();

    // The honest error, not an infinite skeleton.
    expect(degraded()).not.toBeNull();
    expect(skeletons()).toBeNull();

    // And the card is not a dead end: Retry issues a new attempt and the feed recovers.
    h.transport = async () => page([fixtureJob(1), fixtureJob(2)], false, 2);
    await act(async () => {
      fireEvent.click(screen.getByText("Retry"));
    });
    await flush();
    expect(cardIds()).toEqual(["fx-1", "fx-2"]);
    expect(degraded()).toBeNull();
  });

  it("leaves a slow but working load alone when it lands inside the ceiling", async () => {
    vi.useFakeTimers();
    h.user = USER;
    h.isPro = true;
    let release: (v: any) => void = () => {};
    h.transport = async () =>
      new Promise((resolve) => {
        release = resolve;
      });

    render(<JobsPage />);
    await flush();
    expect(h.calls.length).toBeGreaterThan(0);

    // Slow (past the 8s rule of thumb, in the 10-22s band the live site shows) but still working: no error card
    // while it is short of the ceiling.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20000);
    });
    await flush();
    expect(degraded()).toBeNull();
    expect(skeletons()).not.toBeNull();

    await act(async () => {
      release(page([fixtureJob(1)], false, 1));
    });
    await flush();
    expect(cardIds()).toEqual(["fx-1"]);
    expect(degraded()).toBeNull();
  });
  it("keeps the cards when a re-attempt starts behind rows the page is drawing", async () => {
    // The case the effect's comment promises: rows on screen are the answer while a re-attempt for the query
    // the reader is looking at runs, and a hung re-attempt must not paint the error card over them.
    vi.useFakeTimers();
    h.user = USER;
    h.isPro = true;
    h.prefs = { updatedAt: "2026-01-01T00:00:00.000Z" } as any;
    let call = 0;
    h.transport = async () => {
      call += 1;
      return call === 1 ? page(jobs(range(1, 25)), false) : new Promise(() => {});
    };

    render(<JobsPage />);
    await flush();
    expect(h.calls.length).toBe(1);
    expect(cardIds().length).toBe(25);

    // A late preferences version re-keys the feed; the re-attempt never comes back.
    h.prefs = { updatedAt: "2026-01-02T00:00:00.000Z" } as any;
    await act(async () => {
      window.dispatchEvent(new Event("careermonke_preferences_updated"));
    });
    await flush();
    expect(h.calls.length).toBe(2);
    expect(cardIds().length).toBe(25);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(FEED_STALL_DEADLINE_MS + 100);
    });
    await flush();

    // Still the cards the reader is looking at, and no error card over them.
    expect(cardIds().length).toBe(25);
    expect(degraded()).toBeNull();
  });

  it("still ends a continuation in the error card when the policy hid every row", async () => {
    // Rows in hand that the #44 logo policy hid are not rows on screen: the reader is looking at skeletons, and
    // a continuation that never returns must end in the honest error card, not in skeletons forever. Disarming
    // the ceiling on liveJobs.length instead of on the drawn rows let this state survive.
    vi.useFakeTimers();
    h.user = USER;
    h.isPro = true;
    let call = 0;
    h.transport = async () => {
      call += 1;
      return call === 1
        ? page([fixtureJob(1, { companyDomain: null, applyUrl: "" }), fixtureJob(2, { companyDomain: null, applyUrl: "" })], true, 4)
        : new Promise(() => {});
    };

    render(<JobsPage />);
    await flush();
    expect(h.calls.length).toBe(2);
    expect(cardIds()).toHaveLength(0);
    expect(degraded()).toBeNull();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(FEED_STALL_DEADLINE_MS + 100);
    });
    await flush();

    // The reader gets the error card, which carries Retry, instead of skeletons that never resolve.
    expect(degraded()).not.toBeNull();
    expect(skeletons()).toBeNull();
  });

  it("still ends a filter change in the error card when the old rows are only in memory", async () => {
    // A filter change keeps the previous rows in state while the list shows skeletons. Those rows are not on
    // screen, so the ceiling must not be disarmed by them: if the new request never returns, the reader gets the
    // error card, not skeletons that never resolve.
    vi.useFakeTimers();
    h.desktop = true;
    h.user = USER;
    h.isPro = true;
    let call = 0;
    h.transport = async () => {
      call += 1;
      return call === 1 ? page(jobs(range(1, 25)), false) : new Promise(() => {});
    };

    render(<JobsPage />);
    await flush();
    expect(cardIds().length).toBe(25);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Open all filters drawer" }));
    });
    const dialog = screen.getByRole("dialog", { name: "All Filters" });
    fireEvent.change(within(dialog).getByLabelText("Company"), { target: { value: "example" } });
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Confirm" }));
    });
    await flush();
    expect(h.calls.length).toBe(2);
    // The old rows are in memory, but the reader is looking at skeletons.
    expect(skeletons()).not.toBeNull();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(FEED_STALL_DEADLINE_MS + 100);
    });
    await flush();

    expect(degraded()).not.toBeNull();
    expect(skeletons()).toBeNull();
  });
});
