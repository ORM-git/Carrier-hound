// @vitest-environment jsdom
// Owner, 11 Dec: on /jobs?category=product with saved Country IN, the filter bar rendered "Country (saved): IN"
// while the feed's request went out global and died at 30.8s with zero cards. With the country explicit in the
// URL the same page painted nine cards. The saved values reach the request through `preferences`, so a
// preferences object that lands after the first fetch must refire it - and a saved row without an updatedAt
// used to leave the query key unchanged, so the global answer stayed on screen.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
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
    const prefs = deferred<any>();
    h.prefs = prefs.promise;
    h.user = { id: "saved-prefs-user", email: "fixture@example.invalid" };
    h.transport = async () => page([fixtureJob(1)], false, 1);
    window.history.replaceState(null, "", "/jobs?category=product");

    vi.useFakeTimers();
    render(<JobsPage />);
    await flush();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6500);
    });
    await flush();
    expect(screen.queryAllByTestId("job-card").length).toBeGreaterThan(0);

    // The membership changes and the refetch hangs: the global rows must not stay under a saved-IN chip.
    const hang = deferred<any>();
    h.transport = async () => hang.promise;
    await act(async () => {
      prefs.resolve({ countryCode: "IN", employmentTypes: ["full-time"] });
      await vi.advanceTimersByTimeAsync(50);
    });
    await flush(20);

    expect(screen.queryAllByTestId("job-card").length).toBe(0);
  });
});
