// @vitest-environment jsdom
// Cold deploy, 11 Dec: the first visit after a deploy sat on the skeleton for 43s and reached a card at 83s. The
// page-1 request is gated on the initial context (auth, the resume profile, the saved preferences) so the first
// call is the personalized one rather than a guest call that gets aborted and repeated. Those reads are separate
// Supabase round trips with no bound of their own, so one that never settles kept the feed request from being
// issued at all, with nothing in flight and nothing on screen to bound it. The gate now opens on a deadline once
// the session is known, and a context that lands later re-keys the feed once.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { fixtureJob, flush, h, installBrowserStandIns, page, resetHarness } from "./jobsHarness";
import { FEED_BOOTSTRAP_GATE_MS } from "@/lib/jobs/feedBootstrapGate";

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

const USER = { id: "gate-user", email: "fixture@example.invalid" };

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

describe("the first page-1 request under a slow initial context", () => {
  // Owner, 13 Dec: "Feed 3 4 second jaldi lelo". The request no longer waits for the account context behind a
  // deadline: it is issued as soon as the session is known, and the one-request latch keeps a late arrival from
  // firing a second one on the same load.
  it("is issued as soon as the session is known, while the preferences read is still open", async () => {
    h.user = USER;
    h.isPro = true;
    // A preferences read that never settles: a stalled Supabase round trip on a cold start.
    h.prefs = new Promise(() => {}) as any;
    h.transport = async () => page([fixtureJob(1)], false, 1);

    render(<JobsPage />);
    await flush();

    // No timer to advance: the session alone is enough now.
    expect(h.calls.length).toBeGreaterThan(0);
  });

  it("a preferences read that lands after the request does not fire a second one on the same load", async () => {
    h.user = USER;
    h.isPro = true;
    let settlePrefs: (v: any) => void = () => {};
    h.prefs = new Promise((res) => { settlePrefs = res; }) as any;
    h.transport = async () => page([fixtureJob(1)], false, 1);

    render(<JobsPage />);
    await flush();
    const issued = h.calls.length;
    expect(issued).toBeGreaterThan(0);

    // The saved row arrives late (country + job type would change the request if it were re-keyed).
    await act(async () => {
      settlePrefs({ countryCode: "IN", employmentTypes: ["full-time"], roles: ["designer"] });
      await flush();
    });

    expect(h.calls.length).toBe(issued);
  });
});
