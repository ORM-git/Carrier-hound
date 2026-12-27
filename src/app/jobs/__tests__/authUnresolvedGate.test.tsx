// @vitest-environment jsdom
// Row A (main, 20 Dec 2026): the page decides "guest" from a null session read, and two surfaces further in than the
// header pay for it.
//
// A cold load can answer null while the browser still holds a session (the cookie restore races the page's own 44
// scripts; measured on 6d14ee70: TTFB 1.7s, first paint 2.0s, feed answer 4.3-4.9s). The page retries once after 800ms,
// and when that also answers null it opens the gate and sends the feed with no Authorization header - so the route
// answers as a guest and the first page prints "Not scored yet" - while the plan reads as Free and the Pro filters are
// drawn locked. The header fix (guestPaintWithStoredSession) took the first of these; these cells take the other two.
//
// The rule they pin: while the browser holds a session the page cannot read yet, the page does not ask the feed as a
// guest and does not claim a plan. The wait is bounded by the same grace as the header, so a hung auth read cannot
// starve the page.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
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

import JobsPage from "@/app/jobs/page";

const AUTH_KEY = "sb-fixture-auth-token";
const feedCalls = () => h.calls.length;

async function settle(ms: number) {
  await act(async () => {
    await flush();
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
    await flush();
  });
}

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  localStorage.clear();
  sessionStorage.clear();
  window.history.replaceState(null, "", "/jobs");
  h.transport = async () => page([fixtureJob(1, { id: "feed-1", title: "A Real Role" })], false, 1);
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  window.history.replaceState(null, "", "/jobs");
});

describe("a stored session the page cannot read yet is not a guest", () => {
  it("does not ask the feed as a guest while the session is unresolved", async () => {
    // The request that goes out here carries no bearer, so the route answers as a guest and every card loses its score.
    localStorage.setItem(AUTH_KEY, "{}");
    h.user = null;

    render(<JobsPage />);
    await settle(1000);

    expect(feedCalls()).toBe(0);
  });

  it("does not claim a plan while the session is unresolved", async () => {
    // With user null the billing read answers for a guest, so the plan resolves as Free and every Pro filter is drawn
    // locked. A paying reader must not be shown that for a session the page simply has not read yet.
    localStorage.setItem(AUTH_KEY, "{}");
    h.user = null;
    // The billing answer lands quickly here on purpose: that is what would otherwise settle the plan as Free and draw
    // the locks. The session is the only thing still unanswered, so the plan claim must wait for it.
    h.proRead = async () => ({ isPro: false, isDefinitive: true });

    render(<JobsPage />);
    await settle(1500);

    expect(screen.queryAllByLabelText(/locked/i)).toHaveLength(0);
    expect(screen.queryAllByText(/Upgrade to Pro/i)).toHaveLength(0);
  });

  it("a hung auth read cannot starve the page: the feed fires once the grace ends", { timeout: 20000 }, async () => {
    // The bound. A stale or hung session must not leave the reader on a skeleton for ever.
    localStorage.setItem(AUTH_KEY, "{}");
    h.user = null;

    render(<JobsPage />);
    await settle(6000);

    expect(feedCalls()).toBeGreaterThan(0);
  });

  it("a reader with no stored session is a guest and is served immediately", async () => {
    // The other half: nothing about the guest path changes.
    h.user = null;

    render(<JobsPage />);
    await settle(2500);

    expect(feedCalls()).toBeGreaterThan(0);
  });
});
