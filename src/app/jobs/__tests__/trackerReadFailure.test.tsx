// @vitest-environment jsdom
// The Applied tab read the tracker inside a catch that turned a failed read into an empty list, so "No tracked
// applications yet" was shown to a user who has applied to jobs. That is a false answer about their own record, and
// acting on it means applying twice. It also matters one layer down: the same load set the resume state to "none" on
// a failed profile read, which silently re-ranks the whole feed as if the reader had no resume.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { fixtureJob, flush, h, installBrowserStandIns, page, resetHarness } from "./jobsHarness";

const tracker = { fail: false };

vi.mock("@/lib/jobs/service", async () => (await import("./jobsHarness")).jobsServiceMock());
vi.mock("@/lib/auth/session", async () => (await import("./jobsHarness")).sessionMock());
vi.mock("@/lib/billing/subscription", async () => (await import("./jobsHarness")).billingMock());
vi.mock("@/lib/tracker/storage", async () => {
  const base: any = await (await import("./jobsHarness")).trackerMock();
  return {
    ...base,
    getTrackedApplications: async () => {
      if (tracker.fail) throw new Error("network down");
      return h.apps;
    },
  };
});
vi.mock("@/lib/resume/storage", async () => (await import("./jobsHarness")).resumeStorageMock());
vi.mock("next/navigation", async () => (await import("./jobsHarness")).navigationMock());
vi.mock("@/lib/analytics/funnel", async () => (await import("./jobsHarness")).funnelMock());
vi.mock("@/lib/supabase/client", async () => (await import("./jobsHarness")).supabaseClientMock());
vi.mock("react-toastify", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), error2: vi.fn(), info: vi.fn() }) }));

import JobsPage from "@/app/jobs/page";

const USER = { id: "tracker-user", email: "fixture@example.invalid" };

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  tracker.fail = false;
  localStorage.clear();
  window.history.replaceState(null, "", "/jobs");
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/jobs");
});

describe("the Applied tab when the tracker read failed", () => {
  it("does not claim there are no tracked applications", async () => {
    h.user = USER;
    tracker.fail = true;
    h.transport = async () => page([fixtureJob(1)], false, 1);
    window.history.replaceState(null, "", "/jobs?tab=applied");

    render(<JobsPage />);
    await flush(20);

    await waitFor(() => expect(screen.queryByText("No tracked applications yet")).toBeNull());
    expect(screen.getByText("Couldn't load your applications")).toBeTruthy();
  });

  it("still says there are none when the read succeeded and the user has applied to nothing", async () => {
    h.user = USER;
    h.apps = [];
    h.transport = async () => page([fixtureJob(1)], false, 1);
    window.history.replaceState(null, "", "/jobs?tab=applied");

    render(<JobsPage />);
    await flush(20);

    await waitFor(() => expect(screen.getByText("No tracked applications yet")).toBeTruthy());
  });
});
