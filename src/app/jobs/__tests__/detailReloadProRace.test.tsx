// @vitest-environment jsdom
// CI flake, 10 Dec (four separate jobs): test-url-state-assertions.ts timed out at 24-36s on its LAST step, the
// reload of /jobs?id=<uuid>. The step before it already waits 20s for the same selector, so the detail really was
// not rendering. Two shapes came out of the CI logs. The 25s ones fail the assert that the URL still carries
// id=: the URL-init effect re-runs whenever the billing answer changes, so a cold load issues a locked
// (isPro=false) detail read and then a Pro one, and when the locked read settles first it clears
// pendingJobIdRef and sets not-found, the URL-sync effect then deletes id=, and the re-run finds nothing to
// restore. The 35s ones are the test's own settle gate swallowing a destroyed-context error (see the script).
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import type { LiveJob } from "@/lib/jobs/service";
import { deferred, fixtureJob, flush, h, installBrowserStandIns, page, range, resetHarness } from "./jobsHarness";

// The billing answer is what re-runs the URL-init effect, so this test holds it and releases it by hand.
const billingGate = vi.hoisted(() => {
  let release!: (v: { isPro: boolean; isDefinitive: boolean }) => void;
  let promise = Promise.resolve({ isPro: false, isDefinitive: false });
  return {
    armed: false,
    arm() {
      this.armed = true;
      promise = new Promise((resolve) => {
        release = resolve;
      });
    },
    disarm() {
      this.armed = false;
    },
    release(v: { isPro: boolean; isDefinitive: boolean }) {
      this.armed = false;
      release(v);
    },
    get promise() {
      return promise;
    },
  };
});

vi.mock("@/lib/jobs/service", async () => (await import("./jobsHarness")).jobsServiceMock());
vi.mock("@/lib/auth/session", async () => (await import("./jobsHarness")).sessionMock());
vi.mock("@/lib/billing/subscription", async () => {
  const actual = await vi.importActual<any>("@/lib/billing/subscription");
  return {
    ...actual,
    getProAccessStatus: async () => {
      if (billingGate.armed) return billingGate.promise;
      const { h: harness } = await import("./jobsHarness");
      return { isPro: harness.isPro, isDefinitive: harness.proDefinitive };
    },
  };
});
vi.mock("@/lib/tracker/storage", async () => (await import("./jobsHarness")).trackerMock());
vi.mock("@/lib/resume/storage", async () => (await import("./jobsHarness")).resumeStorageMock());
vi.mock("next/navigation", async () => (await import("./jobsHarness")).navigationMock());
vi.mock("@/lib/analytics/funnel", async () => (await import("./jobsHarness")).funnelMock());
vi.mock("@/lib/supabase/client", async () => (await import("./jobsHarness")).supabaseClientMock());
vi.mock("react-toastify", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn() }) }));

import JobsPage from "@/app/jobs/page";

const USER = { id: "fx-user", email: "fixture@example.invalid" };
const JOB_ID = "7c9e6679-7425-40de-944b-e07fc1f90ae7";

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  billingGate.disarm();
  localStorage.clear();
  // router.replace is how the URL sync writes the query string. A stub that leaves the URL alone cannot show
  // a dropped id=, which is exactly the state the reload restore has to survive.
  h.router.replace.mockImplementation((url: string) => {
    window.history.replaceState({}, "", url);
  });
});
afterEach(() => {
  cleanup();
  billingGate.disarm();
  window.history.replaceState(null, "", "/jobs");
});

describe("reloading a job detail while the billing answer lands", () => {
  it("keeps the detail the Pro read opened when the locked read settles last", async () => {
    h.user = USER;
    h.isPro = true;
    h.proDefinitive = true;
    h.transport = async () => page(range(1, 5).map((i) => fixtureJob(i)), false);

    // The locked read is slow and finds nothing; the Pro read answers at once with the job.
    const lockedRead = deferred<LiveJob | null>();
    h.byId = (_id: string, isPro: boolean) => (isPro ? Promise.resolve(fixtureJob(7)) : lockedRead.promise);

    window.history.replaceState(null, "", `/jobs?id=${JOB_ID}`);
    render(<JobsPage />);

    // The Pro read has opened the detail.
    await waitFor(() => expect(screen.queryAllByLabelText("Back to jobs list").length).toBeGreaterThan(0));
    await flush();

    // The locked read now settles with nothing. It is the older read; it must not close the detail.
    await act(async () => {
      lockedRead.resolve(null);
    });
    await flush();

    expect(screen.queryAllByLabelText("Back to jobs list").length).toBeGreaterThan(0);
    expect(screen.queryByText(/no longer available|not found/i)).toBeNull();
  });

  it("still restores the job when the locked read settles before the billing answer", async () => {
    h.user = USER;
    h.isPro = true;
    h.proDefinitive = true;
    h.transport = async () => page(range(1, 5).map((i) => fixtureJob(i)), false);

    const lockedRead = deferred<LiveJob | null>();
    h.byId = (_id: string, isPro: boolean) => (isPro ? Promise.resolve({ ...fixtureJob(7), id: JOB_ID }) : lockedRead.promise);

    // A cold load: the billing answer is still in flight when the page reads the URL.
    billingGate.arm();
    window.history.replaceState(null, "", `/jobs?id=${JOB_ID}`);
    render(<JobsPage />);

    // The locked read answers first, with nothing. This is the state that lets the URL sync drop id=.
    await act(async () => {
      lockedRead.resolve(null);
    });
    await flush();

    // The billing answer lands, the page learns it is a Pro user, and the URL-init effect re-runs.
    await act(async () => {
      billingGate.release({ isPro: true, isDefinitive: true });
    });
    await flush();

    await waitFor(() => expect(screen.queryAllByLabelText("Back to jobs list").length).toBeGreaterThan(0));
    expect(window.location.search).toContain(`id=${JOB_ID}`);
  });
});
