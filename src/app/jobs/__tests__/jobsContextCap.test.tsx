// @vitest-environment jsdom
// Parent, 10 Dec (#1528): the feed fires only after the mount context settles, so a read that never settles used to
// mean the feed request was never issued at all. The bootstrap now flips accessContextReady on a timer regardless.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { fixtureJob, flush, h, installBrowserStandIns, page, resetHarness } from "./jobsHarness";

vi.hoisted(() => {
  process.env.JOBS_CONTEXT_CAP_MS = "250";
});

vi.mock("@/lib/jobs/service", async () => (await import("./jobsHarness")).jobsServiceMock());
vi.mock("@/lib/auth/session", async () => (await import("./jobsHarness")).sessionMock());
// A billing read that never settles, like a Supabase auth lock that never releases.
vi.mock("@/lib/billing/subscription", () => ({ getProAccessStatus: () => new Promise(() => {}) }));
vi.mock("@/lib/tracker/storage", async () => (await import("./jobsHarness")).trackerMock());
vi.mock("@/lib/resume/storage", async () => (await import("./jobsHarness")).resumeStorageMock());
vi.mock("next/navigation", async () => (await import("./jobsHarness")).navigationMock());
vi.mock("@/lib/analytics/funnel", async () => (await import("./jobsHarness")).funnelMock());
vi.mock("@/lib/supabase/client", async () => (await import("./jobsHarness")).supabaseClientMock());
vi.mock("react-toastify", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn() }) }));

(globalThis as any).React = React;

import JobsPage from "@/app/jobs/page";
import { TIER_SETTLE_RACE_MS } from "@/lib/jobs/feedBootstrapGate";

const USER = { id: "fx-user", email: "fixture@example.invalid" };

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/jobs");
});

describe("context bootstrap (#1528, and 11 Dec: billing does not gate the first page)", () => {
  it("fires the feed once the tier's bounded wait passes, even when billing never settles, and draws nothing billing owns until it answers", async () => {
    h.user = USER;
    h.transport = async () => page([fixtureJob(1)], false, 1);

    window.history.replaceState(null, "", "/jobs");
    render(<JobsPage />);
    await flush();

    // #1528's promise was that a stalled billing read can never HOLD the feed, and the 250ms race keeps it: the
    // request waits for the tier no longer than TIER_SETTLE_RACE_MS. The original version of this test demanded a
    // literal zero-wait, which was stricter than that promise and is what let the tier land after the first page had
    // already gone out. So: inside the bound, nothing is asked yet...
    expect(h.calls.length).toBe(0);

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, TIER_SETTLE_RACE_MS + 100));
    });
    await flush();

    // ...and once it passes the feed is asked, with the billing read still pending. That is the half of the promise
    // that must never regress.
    expect(h.calls.length).toBeGreaterThan(0);

    // The other half: the page draws nothing billing owns while the tier is unknown. The row is on screen and its
    // company is still masked, because entitlement is decided by the server and the client has no answer yet.
    expect(screen.queryByText("Fixturecorp 1")).toBeNull();
    expect(screen.getAllByText(/Verified Employer/).length).toBeGreaterThan(0);

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 500));
    });
    await flush();

    // One page load, one request: a billing answer that never arrives cannot add a second.
    expect(h.calls.length).toBe(1);
  });
});
