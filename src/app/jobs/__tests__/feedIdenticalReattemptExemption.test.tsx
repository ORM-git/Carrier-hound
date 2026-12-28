// @vitest-environment jsdom
// Measured live, 15 Dec: a signed-in /jobs load asked for page 1 twice, 1.76s and 1.86s, for the same rows - one
// full feed query and one round trip spent on nothing. The cause is a preferences or profile version landing late:
// it re-keys the feed, and the request it produces is byte-for-byte the one that just succeeded. The exemption skips
// that re-attempt inside a ten-second window.
//
// Two things have to stay true for the skip to be safe, and both are asserted here rather than intended:
//   1. a preferences save always refetches, because the reader changed something - the exemption's bypass;
//   2. a filter change inside the window is never answered from the kept copy.
// Each case names the mutation it fails under, and each was run against that mutation.
// The exemption is only reachable when the context read runs past the bootstrap cap, so the cap is shortened here.
// It is read at module load, which is why it is set before the page is imported.
vi.hoisted(() => {
  process.env.JOBS_CONTEXT_CAP_MS = "200";
});

import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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
  h.user = USER;
  h.prefs = { updatedAt: "2026-01-01T00:00:00.000Z" } as any;
  h.transport = async () => page(jobs(range(1, 25)), false);
  window.history.replaceState(null, "", "/jobs");
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/jobs");
});

async function landFirstPage() {
  render(<JobsPage />);
  await waitFor(() => expect(h.calls.length).toBe(1));
  await flush();
  expect(titles().size).toBe(25);
  expect(skeletons()).toBeNull();
}

describe("the identical re-attempt exemption", () => {
  it("does not re-ask the question that just succeeded when a late preferences read re-keys the feed", async () => {
    // The live shape of the duplicate, and the only shape that reaches the exemption: page one leaves, and a
    // preferences read then lands with a newer version marker and the same values.
    //
    // 28 Dec 2026 (#3958). This cell used to hold the preferences read open BEFORE page one went out, which in this
    // harness also held the identity: the page's context read resolves both from the same place, so the cell exercised
    // two events at once - "a version marker landed late" and "page one was served as a guest page and the identity then
    // landed". The old gate made the second impossible (the feed could not be issued before the session resolved), which
    // is why the cell never had to tell them apart; the first-fetch card creates it on purpose, and the two events have
    // opposite right answers: a version marker with the same values must NOT re-ask, and a guest page MUST be replaced.
    // This cell now isolates the first event - the identity lands on its own, then only the preferences read lands - and
    // the guest-page shape is covered by
    // `firstPageBeforeSession.test.tsx` > "does not leave the reader on the guest page: the reconcile asks again".
    //
    // Fails either way it should: delete the exemption and the second call appears; make page one a guest page and the
    // reconcile adds the second call. Both were run.
    const prefsGate = deferred<any>();
    h.prefsRead = () => prefsGate.promise;

    render(<JobsPage />);
    // The identity lands without the preferences read: the auth event is the page's own recovery path, and it is what a
    // real session delivers while the context read is still open.
    await act(async () => {
      h.authCallback?.("SIGNED_IN", { user: USER, access_token: "fixture-token" });
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    await waitFor(() => expect(h.calls.length).toBe(1), { timeout: 4000 });
    await flush();

    await act(async () => {
      prefsGate.resolve({ updatedAt: "2026-01-02T00:00:00.000Z" });
    });
    await flush();

    expect(h.calls.length).toBe(1);
    expect(titles().size).toBe(25);
    expect(skeletons()).toBeNull();
  });

  it("refetches when the reader saves preferences, even though the request it would issue is identical", async () => {
    // The bypass. A save changes no wire field here - same filters, same rows on screen, well inside ten seconds -
    // so without it the exemption would answer the save from the kept copy. Fails if the bypass is removed.
    await landFirstPage();

    h.prefs = { updatedAt: "2026-01-02T00:00:00.000Z" } as any;
    await act(async () => {
      window.dispatchEvent(new Event("careermonke_preferences_updated"));
    });

    await waitFor(() => expect(h.calls.length).toBe(2));
    await flush();
    expect(titles().size).toBe(25);
  });

  it("refetches when a filter changes inside the ten-second window", async () => {
    // A filter change is a different question, so it can never be answered from the kept copy. Fails if the
    // exemption compares anything less than the full set of fields that go on the wire.
    h.desktop = true;
    h.isPro = true;
    h.proDefinitive = true;
    await landFirstPage();

    fireEvent.click(screen.getByRole("button", { name: /^Work model filter:/ }));
    const dialog = screen.getByRole("dialog", { name: "Filter by Work Model" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Clear" }));
    fireEvent.click(within(dialog).getByLabelText("Remote anywhere"));
    fireEvent.click(within(dialog).getByRole("button", { name: "Confirm" }));

    await waitFor(() => expect(h.calls.length).toBe(2));
    expect(h.calls[1].remoteOnly).toBe(true);
  });
});
