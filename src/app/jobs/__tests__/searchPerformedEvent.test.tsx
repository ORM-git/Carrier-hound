// @vitest-environment jsdom
// Owner, 18 Dec (analytics spec, item 1): the feed could count pageviews and impressions but not the thing the reader
// actually did - search. This is the wiring test: one event per (query, sort, surface), carrying the count the response
// landed with, and nothing at all before a query exists.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, waitFor } from "@testing-library/react";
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

const ph = vi.hoisted(() => ({ phCapture: vi.fn(), phIdentify: vi.fn(), phReset: vi.fn(), initPostHog: vi.fn() }));
vi.mock("@/lib/analytics/posthog", () => ph);

import JobsPage from "@/app/jobs/page";

const USER = { id: "search-event-user", email: "fixture@example.invalid" };
beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  localStorage.clear();
  sessionStorage.clear();
  Object.values(ph).forEach((f) => f.mockReset());
  h.user = USER;
  h.isPro = true;
  h.desktop = true;
  h.transport = async () => page([fixtureJob(1), fixtureJob(2)], false, 42);
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/jobs");
});

const searches = () => ph.phCapture.mock.calls.filter(([e]) => e === "search_performed");

/** The page debounces the search box by 300ms on a real timer, so the event lands after that, not on the next tick. */
async function settleDebounce() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 400));
  });
  await flush();
}

describe("search_performed", () => {
  it("captures one event for a searched page, with the count the response landed with", async () => {
    window.history.replaceState(null, "", "/jobs?search=python");
    render(<JobsPage />);
    await flush();
    await waitFor(() => expect(document.querySelector('[data-testid="job-card"]')).toBeTruthy());
    await settleDebounce();

    const calls = searches();
    expect(calls).toHaveLength(1);
    // The count is the rows the search actually got, not the page's `totalCount` state: that starts at 0 and stays 0
    // when the server's total is an estimate, which is how 15 live events came to report zero results (20 Dec).
    expect(calls[0][1]).toEqual({
      query: "python",
      query_length: 6,
      result_count: 2,
      has_results: true,
      surface: "jobs",
      sort: "match",
      $insert_id: `search:${USER.id}:python:2`,
    });
  }, 20000);

  it("captures nothing when the reader has not searched", async () => {
    render(<JobsPage />);
    await flush();
    await waitFor(() => expect(document.querySelector('[data-testid="job-card"]')).toBeTruthy());
    await settleDebounce();
    expect(searches()).toEqual([]);
  }, 20000);


  // Keeper, 18 Dec: the guard is the point of the event. `user?.id` is in the deps, so auth resolving after the first
  // paint re-runs this effect with an identical query, count, sort and surface - the shape that produced 21 duplicate
  // signup events in 1.5 seconds this morning. Here the search lands as a guest, then the session appears and the page
  // re-reads the user, exactly as it does on a cold boot (jobs/page.tsx:1500). One event, not two.
  it("captures one event when auth resolves after the search", async () => {
    window.history.replaceState(null, "", "/jobs?search=python");
    h.user = null;
    render(<JobsPage />);
    await flush();
    await waitFor(() => expect(document.querySelector('[data-testid="job-card"]')).toBeTruthy());
    await settleDebounce();
    expect(searches()).toHaveLength(1);
    expect((searches()[0][1] as any).$insert_id).toBe("search:anon:python:2");

    // The session arrives: the page's auth listener re-reads the user, and `user?.id` changes under the effect.
    h.user = USER;
    await act(async () => {
      h.authCallback?.("SIGNED_IN", { user: USER });
    });
    await flush();
    await settleDebounce();
    // Still one: the ref holds the query+sort+surface it already fired, so the re-run is a no-op. Deleting that
    // comparison makes this two.
    expect(searches()).toHaveLength(1);
  }, 20000);

  it("a search that comes back empty reports zero rows and has_results false", async () => {
    h.transport = async () => page([], false, 0);
    window.history.replaceState(null, "", "/jobs?search=nonexistentquery");
    render(<JobsPage />);
    await flush();
    await settleDebounce();

    const calls = searches();
    expect(calls).toHaveLength(1);
    expect(calls[0][1].result_count).toBe(0);
    expect(calls[0][1].has_results).toBe(false);
  }, 20000);

  it("a failed read sends neither count field, because an unknown count is not zero", async () => {
    h.transport = async () => ({ ...page([], false, 0), isDegraded: true } as any);
    window.history.replaceState(null, "", "/jobs?search=engineer");
    render(<JobsPage />);
    await flush();
    await settleDebounce();

    const calls = searches();
    expect(calls).toHaveLength(1);
    const props = calls[0][1] as Record<string, unknown>;
    expect("result_count" in props).toBe(false);
    expect("has_results" in props).toBe(false);
    expect(String(props.$insert_id)).toContain(":unknown");
  }, 20000);
});
