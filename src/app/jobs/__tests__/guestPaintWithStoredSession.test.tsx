// @vitest-environment jsdom
// CM item 3 ("after signin - load screen"), 20 Dec 2026.
//
// On a cold load the session read can answer null while the browser still holds a session: the cookie restore races the
// page's own 44 scripts (measured on 6d14ee70: TTFB 1.7s, first paint 2.0s, feed answer 4.3-4.9s). The page retries the
// read once after 800ms and then declares the session resolved, with a null user, so a signed-in reader is shown
// "Log in / Get started" over their own live session until the auth event lands and the bar swaps - seen on screen at
// 1.6s with the session cookie present. The 13 Dec audit fixed the window BEFORE the first answer (authResolved); this
// is the window after it, and the page already knows the difference elsewhere (hasStoredSession drives the resume state
// and the demo's signedIn prop).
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

/** Long enough for the page's own 800ms session retry to answer and give up. */
async function settlePastTheRetry() {
  await act(async () => {
    await flush();
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 1000));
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

describe("a stored session is not a guest while the read is still answering null", () => {
  it("does not paint the guest pair over a session the browser still holds", async () => {
    // The browser holds a session; the read answers null (cookie restore still in flight).
    localStorage.setItem(AUTH_KEY, "{}");
    h.user = null;

    render(<JobsPage />);
    await settlePastTheRetry();

    expect(screen.queryByTestId("app-mobile-guest-login")).toBeNull();
    expect(screen.queryByTestId("app-mobile-guest-signup")).toBeNull();
    expect(screen.queryByText("Get started")).toBeNull();
  });

  it("a reader with no stored session is still a guest and keeps the pair", async () => {
    // The other half: a real guest must not be left without a way in.
    h.user = null;

    render(<JobsPage />);
    await settlePastTheRetry();

    expect(screen.getAllByText("Log in").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Get started").length).toBeGreaterThan(0);
  });

  it("a resolved session renders the account, not the guest pair", async () => {
    localStorage.setItem(AUTH_KEY, "{}");
    h.user = { id: "u1", email: "u1@example.com" };

    render(<JobsPage />);
    await settlePastTheRetry();

    expect(screen.queryByTestId("app-mobile-guest-login")).toBeNull();
    expect(screen.queryByText("Get started")).toBeNull();
  });
});
