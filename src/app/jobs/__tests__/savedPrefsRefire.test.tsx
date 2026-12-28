// @vitest-environment jsdom
// Owner, 11 Dec: on /jobs?category=product with saved Country IN, the filter bar rendered "Country (saved): IN"
// while the feed's request went out global and died at 30.8s with zero cards. With the country explicit in the
// URL the same page painted nine cards. The saved values reach the request through `preferences`, so a
// preferences object that lands after the first fetch must refire it - and a saved row without an updatedAt
// used to leave the query key unchanged, so the global answer stayed on screen.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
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

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  localStorage.clear();
  window.history.replaceState(null, "", "/jobs");
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("a saved country that lands after the first fetch", () => {
  it("refires the feed with it instead of keeping the global answer", async () => {
    const prefs = deferred<any>();
    h.prefs = prefs.promise;
    h.user = { id: "saved-prefs-user", email: "fixture@example.invalid" };
    h.transport = async () => page([fixtureJob(1)], false, 1);
    window.history.replaceState(null, "", "/jobs?category=product");

    // The context bootstrap has a cap: when the preferences read is slower than it, the feed opens without
    // preferences and the saved values arrive afterwards. That is the live shape.
    vi.useFakeTimers();
    render(<JobsPage />);
    await flush();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6500);
    });
    await flush();

    expect(h.calls.length).toBeGreaterThan(0);
    expect(h.calls[0].preferences ?? null).toBeNull();

    // The saved row carries no updatedAt, which is the case that used to leave the query key unchanged.
    await act(async () => {
      prefs.resolve({ countryCode: "IN", employmentTypes: ["full-time"] });
      await vi.advanceTimersByTimeAsync(50);
    });
    await flush(40);

    expect(h.calls.length).toBeGreaterThan(1);
    const last = h.calls[h.calls.length - 1];
    expect(last.preferences?.countryCode).toBe("IN");
    expect(last.preferences?.employmentTypes).toEqual(["full-time"]);
  });

  it("takes the wrong rows off screen while the membership refetch is in flight", async () => {
    // Owner, 24 Dec 2026: the list must not drop away while a newer answer is on its way - 4 to 11 seconds of skeletons
    // was the "nothing happens at all" complaint ("Wo niche nhi jaa rha he"). That rule (`page.tsx:2450` and `:703`)
    // keeps the previous rows on screen dimmed and inert instead of blanking the column, and it applies to a membership
    // change exactly as it does to a filter change.
    //
    // 28 Dec 2026 (#3958). This cell used to assert the pre-24-Dec behaviour - zero cards - and it passed because page
    // one's rows were attributed to no reader: the identity landed with the preferences read, so `rowsOwnerRef` was
    // null when the rows arrived, the landing looked like a different owner, and the list was cleared. The first-fetch
    // card lands the identity before page one, so those rows now belong to the reader and the 24 Dec rule keeps them.
    // The cell therefore asserts the reader-facing outcome instead of a count, which is what let it survive a rule
    // change unnoticed: the rows are present, they are inert, the strip says the list is updating, and the answer
    // replaces them.
    //
    // A/B (both run): with the identity put back below the preferences read (`setUser(u)` where it was before 28 Dec)
    // the first assertion reds - the column is blank, which is the behaviour this cell used to demand. With the
    // identity landing first it is green.
    const firstJob = fixtureJob(1);
    const secondJob = fixtureJob(2);
    const prefs = deferred<any>();
    h.prefs = prefs.promise;
    h.user = { id: "saved-prefs-user", email: "fixture@example.invalid" };
    h.transport = async () => page([firstJob], false, 1);
    const byId = vi.fn(async () => null);
    h.byId = byId;
    window.history.replaceState(null, "", "/jobs?category=product");

    vi.useFakeTimers();
    render(<JobsPage />);
    await flush();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6500);
    });
    await flush();
    const cardIds = () => screen.queryAllByTestId("job-card").map((el) => el.getAttribute("data-job-id"));
    expect(cardIds()).toEqual([firstJob.id]);

    // The membership changes and the refetch hangs: the global rows must not stay READABLE under a saved-IN chip.
    const hang = deferred<any>();
    h.transport = async () => hang.promise;
    await act(async () => {
      prefs.resolve({ countryCode: "IN", employmentTypes: ["full-time"] });
      await vi.advanceTimersByTimeAsync(50);
    });
    await flush(20);

    // Present, not blanked (owner, 24 Dec) - and inert, which is the half that makes keeping them safe.
    expect(cardIds(), "the column was blanked while the refetch was in flight").toEqual([firstJob.id]);
    const card = screen.getAllByTestId("job-card")[0];
    expect(card.getAttribute("data-feed-stale"), "the wrong rows are not marked stale").toBe("true");
    expect(card.getAttribute("aria-disabled"), "a stale row is not inert for assistive tech").toBe("true");
    expect(card.getAttribute("tabindex"), "a stale row can still be reached by keyboard").toBe("-1");
    expect(screen.queryByTestId("feed-updating"), "nothing says the list is updating").toBeTruthy();
    // The half a count cannot see: a tap on a stale card must not open a job the reader has already filtered away.
    fireEvent.click(card);
    await flush(10);
    expect(byId.mock.calls.length, "a stale card opened a job from the old list").toBe(0);

    // And the answer replaces them: the rule is "keep them until the answer lands", not "keep them".
    await act(async () => {
      hang.resolve(page([secondJob], false, 1));
      await vi.advanceTimersByTimeAsync(50);
    });
    await flush(20);
    expect(cardIds(), "the answer never replaced the rows it was asked for").toEqual([secondJob.id]);
    expect(screen.queryByTestId("feed-updating"), "the strip stayed up after the answer landed").toBeNull();
  });
});
