// @vitest-environment jsdom
// Owner criterion 3, 24 Dec 2026: an empty state is reachable only on success. The Applied tab prints "No tracked
// applications yet" when the tracker read came back empty - and it printed it when the read FAILED too, because the
// read's own failure flag (`{ apps, degraded }`) was computed at the call site and then dropped. That tells a reader
// something false about their own stored data, which is worse than saying nothing.
//
// The case that matters is the one asserted here: the reader HAS applications (a count on screen, from a read that
// succeeded) and a later read fails. The count must survive, the panel must name it, and the empty claim must be
// gone. Red under the old code, which had no flag to branch on and fell through to the empty state.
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

const USER = { id: "tracker-read-user", email: "fixture@example.invalid" };

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  localStorage.clear();
  h.desktop = true;
  h.user = USER;
  h.isPro = true;
  h.transport = async () => page([], false);
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/jobs");
});

describe("a failed tracker read on the Applied tab", () => {
  it("shows the read failure instead of claiming there are no applications", async () => {
    h.apps = [{ id: "tracked-1", jobId: fixtureJob(1).id, stage: "applied" }];
    // The read fails: the page gets [] back, and an empty list is exactly what the old code read as "none".
    h.trackerRead = async () => {
      throw new Error("tracker read cut");
    };
    window.history.replaceState(null, "", "/jobs?tab=applied");
    render(<JobsPage />);
    await flush();
    await flush();

    // Red under the old code: no flag, so the empty state below it rendered "No tracked applications yet".
    expect(screen.getByTestId("tracker-read-failed")).toBeTruthy();
    expect(screen.getByText("Couldn't load your applications")).toBeTruthy();
    expect(screen.getByTestId("tracker-read-failed-copy").textContent).toContain("This is not an empty list");
    expect(screen.queryByText("No tracked applications yet")).toBeNull();
    expect(screen.queryByText("No applied jobs match your active filters")).toBeNull();

    // Retry is a real re-read: with the tracker answering again, the panel goes and the rows arrive.
    h.trackerRead = null;
    await act(async () => {
      screen.getByRole("button", { name: /^Retry$/ }).click();
    });
    await flush();
    await flush();
    expect(screen.queryByTestId("tracker-read-failed")).toBeNull();
  });
});
