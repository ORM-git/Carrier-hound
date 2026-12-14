// @vitest-environment jsdom
/**
 * The two reads the first page request carries are issued together (main, 15 Dec).
 *
 * Measured on live (84801731, 390): candidate_profiles finished, user_preferences started 4-9ms later and took
 * another 633-959ms, and the feed request left 18-46ms after it returned. Two independent Supabase round trips, one
 * behind the other, on the first card's critical path - the largest piece of the pre-feed offset that is not the
 * document itself.
 *
 * The first case asserts concurrency, not presence: preferences must be requested while the profile read is still
 * unresolved. The second pins the other half of the contract - the gate still waits for those preferences, so the
 * change buys a round trip and not a feed request that goes out with defaults.
 */
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { deferred, fixtureJob, installBrowserStandIns, page, resetHarness, h } from "./jobsHarness";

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
import { TIER_SETTLE_RACE_MS } from "@/lib/jobs/feedBootstrapGate";

const USER = "user-parallel-reads";

beforeAll(() => installBrowserStandIns());
beforeEach(() => {
  resetHarness();
  window.localStorage.clear();
});
afterEach(cleanup);

describe("the context reads the first page waits for", () => {
  it("requests the preferences while the profile read is still in flight", async () => {
    h.user = { id: USER, email: "parallel@fixture.test" };
    const profile = deferred<any>();
    h.candidateProfile = () => profile.promise;
    let prefsCalledFor: string | null = null;
    h.prefsRead = async (id: string) => {
      prefsCalledFor = id;
      return null;
    };

    render(<JobsPage />);

    // Concurrency is the assertion: this resolves only if preferences were asked for before the profile answered.
    await waitFor(() => expect(prefsCalledFor).toBe(USER), { timeout: 3000 });

    profile.resolve({ confirmedAt: "2026-12-01T00:00:00Z" });
    await waitFor(() => expect(prefsCalledFor).toBe(USER));
  }, 15000);

  it("opens the gate at the bound when the tier never answers, rather than waiting for it", async () => {
    // #1528: a stalled billing read cannot hold the first page. It is raced for TIER_SETTLE_RACE_MS and no longer, so
    // the request goes out with the tier unknown and the answer is applied if it lands later (Row 38 unlocks then).
    // Fake timers, so the assertion is about the bound itself: nothing before it, a request after it.
    vi.useFakeTimers();
    try {
      h.user = { id: USER, email: "parallel@fixture.test" };
      h.candidateProfile = async () => null;
      h.prefsRead = async () => ({ roles: ["Backend Engineer"] });
      h.proRead = () => new Promise<any>(() => {});
      h.transport = async (opts: any) => {
        h.calls.push(opts);
        return page([fixtureJob(1)], false, 1);
      };

      render(<JobsPage />);
      // Let the session, the profile and the preferences settle so the race timer is armed.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(Math.max(0, TIER_SETTLE_RACE_MS - 50));
      });
      expect(h.calls.length).toBe(0); // still inside the bound, with the tier unanswered

      await act(async () => {
        await vi.advanceTimersByTimeAsync(100);
      });
      expect(h.calls.length).toBeGreaterThan(0); // opened at the bound, not because the tier answered
      expect(h.calls[0].preferences).toBeTruthy(); // and the preferences still went with it
    } finally {
      vi.useRealTimers();
    }
  }, 15000);

  it("still holds the first page request until those preferences arrive", async () => {
    h.user = { id: USER, email: "parallel@fixture.test" };
    h.candidateProfile = async () => ({ confirmedAt: "2026-12-01T00:00:00Z" });
    const prefs = deferred<any>();
    h.prefsRead = () => prefs.promise;
    h.transport = async (opts: any) => {
      h.calls.push(opts);
      return page([fixtureJob(1)], false, 1);
    };

    render(<JobsPage />);

    // The profile answered at once; nothing may be requested while the preferences are still out.
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(h.calls.length).toBe(0);

    prefs.resolve({ roles: ["Backend Engineer"], categories: ["engineering"] });
    await waitFor(() => expect(h.calls.length).toBeGreaterThan(0), { timeout: 4000 });
  }, 15000);
});
