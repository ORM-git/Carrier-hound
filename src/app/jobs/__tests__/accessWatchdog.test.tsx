// @vitest-environment jsdom
// The header's neutral placeholder is bounded by the allSettled in the mount effect, but getProAccessStatus
// (session, user, then a subscription query retried on a 10s per-attempt cap) and getCandidateProfile have no
// timeout of their own. One hung read would leave accessContextReady false for good, so the 10s watchdog has to
// settle it. This drives the real page with a read that never resolves.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { flush, h, installBrowserStandIns, resetHarness } from "./jobsHarness";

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

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  localStorage.clear();
  window.history.replaceState(null, "", "/jobs");
  // A visitor who might be signed in: the placeholder is what the header shows until the context settles.
  document.cookie = "sb-fixture-auth-token=base64-eyJhbGci";
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  document.cookie = "sb-fixture-auth-token=; expires=Thu, 01 Jan 1970 00:00:00 GMT";
  window.history.replaceState(null, "", "/jobs");
});

describe("the access-context watchdog", () => {
  it("settles the header when the billing read never resolves", async () => {
    vi.useFakeTimers();
    h.user = USER;
    h.hangPro = true;
    render(<JobsPage />);
    await flush();
    expect(screen.queryByTestId("app-top-bar-auth-pending")).toBeTruthy();

    await act(async () => {
      vi.advanceTimersByTime(10_000);
    });
    await flush();

    expect(screen.queryByTestId("app-top-bar-auth-pending")).toBeNull();
  });

  it("settles the header when the profile read never resolves", async () => {
    vi.useFakeTimers();
    h.user = USER;
    h.hangProfile = true;
    render(<JobsPage />);
    await flush();
    expect(screen.queryByTestId("app-top-bar-auth-pending")).toBeTruthy();

    await act(async () => {
      vi.advanceTimersByTime(10_000);
    });
    await flush();

    expect(screen.queryByTestId("app-top-bar-auth-pending")).toBeNull();
  });
});
