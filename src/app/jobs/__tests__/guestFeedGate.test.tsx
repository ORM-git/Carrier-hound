// @vitest-environment jsdom
// A guest has no resume profile and no saved preferences, so neither read can change the request the first page
// makes. Waiting for them was pure latency: measured 12 Dec on a phone-sized guest load, the profile read held the
// first page request to 1.2s warm and 4.8s cold. The gate now opens on the session alone for a guest, and a
// signed-in reader still waits for the reads the request actually carries.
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

const never = () => new Promise<any>(() => {});

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  localStorage.clear();
  sessionStorage.clear();
  window.history.replaceState(null, "", "/jobs");
  h.transport = async () => page([fixtureJob(1)], false, 1);
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/jobs");
});

describe("the first page is not held by reads that cannot change it", () => {
  it("guest: the feed is requested even though the resume profile read never settles", async () => {
    h.user = null;
    h.candidateProfile = never;
    render(<JobsPage />);
    await act(async () => { await flush(); });
    await act(async () => { await flush(); });

    expect(h.calls.length).toBeGreaterThan(0);
    expect(screen.getAllByTestId("job-card")).toHaveLength(1);
  });

  it("signed in: the same read still gates the request, because the request carries the profile", async () => {
    h.user = { id: "guest-gate-user", email: "fixture@example.invalid" };
    h.candidateProfile = never;
    render(<JobsPage />);
    await act(async () => { await flush(); });
    await act(async () => { await flush(); });

    expect(h.calls.length).toBe(0);
  });
});
