// @vitest-environment jsdom
// Owner, 24 Dec 2026, at the screen: a category chip in the signed-in view looked like it did nothing at all.
// Measured live on buildId 15edaf2c7285, signed in as Free: the click went to /api/jobs/recommended and the column
// went to 30 skeletons for the whole request (4 s to the first rows, 11 s to a full list), and the address bar kept
// the old URL until the answer landed. Three things, one surface:
//
//   1. the list stays while the new filter's answer is in flight - dimmed, inert, never labelled with the filter it
//      was not fetched with;
//   2. the address bar names the new filter on the CLICK, not on the response;
//   3. a filter change that fails ends in the error card with Retry, not in a dimmed list that never updates.
//
// Every cell here asserts an observable side effect (a rendered card, the address bar, a request's own parameters),
// and each one is red under the wrong implementation it guards: blanking the list, writing the URL through the
// router, and treating kept rows as this question's answer after a failure.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { GetJobsResult } from "@/lib/jobs/service";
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

const USER = { id: "chip-inflight-user", email: "fixture@example.invalid" };
const skeletons = () => screen.queryByTestId("jobs-skeleton-list");
const cards = () => screen.queryAllByTestId("job-card");
const cardIds = () => cards().map((c) => c.getAttribute("data-job-id"));
const staleCards = () => document.querySelectorAll('[data-feed-stale="true"]');
const updatingLine = () => screen.queryByTestId("feed-updating");
const degraded = () => screen.queryByTestId("search-degraded-state");
const removeCategory = () => screen.getByLabelText("Remove category filter ai-ml");

/** Mount the feed on a category the reader already has, so the remove control is a real filter change. */
async function mountOnCategory(first: GetJobsResult) {
  h.desktop = true;
  h.user = USER;
  h.isPro = true;
  let call = 0;
  h.transport = async () => {
    call += 1;
    return call === 1 ? first : page([], false);
  };
  window.history.replaceState(null, "", "/jobs?category=ai-ml");
  render(<JobsPage />);
  await flush();
  await flush();
  expect(cardIds()).toEqual(["fx-1", "fx-2"]);
  expect(staleCards().length).toBe(0);
}

/** The next page-1 request for the new question, held open so the in-flight window can be inspected. */
function holdNextRequest() {
  const next = deferred<GetJobsResult>();
  h.transport = async () => next.promise;
  return next;
}

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/jobs");
});

describe("a filter change over a list that is already on screen", () => {
  it("keeps the cards, marked as the previous list and inert, until the new answer lands", async () => {
    await mountOnCategory(page([fixtureJob(1), fixtureJob(2)], false));
    const next = holdNextRequest();
    const byId = vi.fn(async () => null);
    h.byId = byId;

    await act(async () => {
      fireEvent.click(removeCategory());
    });
    await flush();

    // Red under the old behaviour: the column went to skeletons here, which is the "nothing happens" report.
    expect(skeletons()).toBeNull();
    expect(cardIds()).toEqual(["fx-1", "fx-2"]);
    // Kept, and visibly not this question's answer.
    expect(staleCards().length).toBe(2);
    expect(updatingLine()).not.toBeNull();
    // Inert: a tap on a stale card must not open a job the reader has just filtered away.
    fireEvent.click(cards()[0]);
    await flush();
    expect(window.location.search).not.toContain("id=");
    expect(byId).not.toHaveBeenCalled();

    await act(async () => {
      next.resolve(page([fixtureJob(7)], false));
    });
    await flush();

    expect(cardIds()).toEqual(["fx-7"]);
    expect(staleCards().length).toBe(0);
    expect(updatingLine()).toBeNull();
    // The control: the same tap on the same card now opens the job, so the cell above proves the guard, not a
    // card that never opens at all.
    fireEvent.click(cards()[0]);
    await flush();
    expect(window.location.search).toContain("id=fx-7");
  });

  it("names the new filter in the address bar on the click, not when the answer lands", async () => {
    await mountOnCategory(page([fixtureJob(1), fixtureJob(2)], false));
    const next = holdNextRequest();

    await act(async () => {
      fireEvent.click(removeCategory());
    });
    await flush();

    // The request is out and unanswered; the address must already say what the reader asked for.
    expect(h.calls.length).toBe(2);
    expect(String(h.calls[1].category ?? "")).toBe("");
    // Red under router.replace: the app router commits the address only after the new route renders, which on this
    // page waits on the feed - measured live as 11 s of the old URL. A history write is synchronous.
    expect(window.location.search).not.toContain("category");
    expect(h.router.replace).not.toHaveBeenCalled();

    await act(async () => {
      next.resolve(page([fixtureJob(7)], false));
    });
    await flush();
    expect(window.location.search).not.toContain("category");
    expect(cardIds()).toEqual(["fx-7"]);
  });

  it("ends a failed filter change in the error card, not in a dimmed list that never updates", async () => {
    await mountOnCategory(page([fixtureJob(1), fixtureJob(2)], false));
    h.transport = async () => {
      throw new Error("filter read cut");
    };

    await act(async () => {
      fireEvent.click(removeCategory());
    });
    await flush();
    await flush();

    // Red if the kept rows are treated as this question's answer: the block is skipped, the dimmed list stays, and
    // the reader is left with two hospitality cards under an engineering chip and nothing to press.
    expect(degraded()).not.toBeNull();
    expect(screen.getByText(/Couldn't load jobs/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Retry$/ })).toBeTruthy();
    expect(cardIds().length).toBe(0);
    expect(updatingLine()).toBeNull();
  });
});
