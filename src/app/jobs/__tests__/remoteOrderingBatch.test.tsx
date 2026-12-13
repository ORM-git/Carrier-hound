// @vitest-environment jsdom
// Owner's spec (11 Dec): with the Remote filter on, one list with confirmed remote data first and unknown
// scope after it. These cases mount the real page, because the two things that were wrong only exist there:
// the gate has to read the work-model value the way the filter does (comma-joined, any case), and the
// ordering has to compose per batch so a later page never pushes a card that is already on screen.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { deferred, fixtureJob, flush, h, installBrowserStandIns, page, resetHarness } from "./jobsHarness";
import type { GetJobsResult } from "@/lib/jobs/service";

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

const confirmed = (n: number) => fixtureJob(n, { remote: true, remoteScope: "worldwide" });
const unknownScope = (n: number) => fixtureJob(n, { remote: true, remoteScope: undefined, location: "Remote" });
const shown = () => screen.queryAllByTestId("job-card").map((c) => c.getAttribute("data-job-id"));

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  localStorage.clear();
  h.isPro = true;
  h.transport = async () => page([], false, 0);
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/jobs");
});

describe("remote ordering on the real jobs page", () => {
  it("orders a single page confirmed-first and keeps every row", async () => {
    window.history.replaceState(null, "", "/jobs?workModel=remote");
    h.transport = async () => page([unknownScope(1), confirmed(2), unknownScope(3)], false, 3);
    render(<JobsPage />);
    await flush();
    expect(shown()).toEqual(["fx-2", "fx-1", "fx-3"]);
  });

  it("reads the work-model value the way the filter does: comma-joined and any case", async () => {
    window.history.replaceState(null, "", "/jobs?workModel=Remote,Hybrid");
    h.transport = async () => page([unknownScope(1), confirmed(2)], false, 2);
    render(<JobsPage />);
    await flush();
    expect(shown()).toEqual(["fx-2", "fx-1"]);
  });

  it("a second batch orders only itself: rows from the first batch do not move", async () => {
    window.history.replaceState(null, "", "/jobs?workModel=remote");
    // Page 2 is held open, so the first batch is on screen before the second one exists - the case the
    // whole-list partition got wrong.
    const second = deferred<GetJobsResult>();
    h.transport = async ({ page: p }: any): Promise<GetJobsResult> =>
      p === 1
        ? { jobs: [unknownScope(1), unknownScope(2), unknownScope(3)], totalCount: 500, hasNextPage: true, nextCursor: "c2" }
        : second.promise;
    render(<JobsPage />);
    await flush();
    expect(shown()).toEqual(["fx-1", "fx-2", "fx-3"]);

    second.resolve({ jobs: [unknownScope(5), confirmed(4)], totalCount: 500, hasNextPage: false, nextCursor: null });
    await flush();

    // The first three keep their positions; the appended batch orders inside itself, confirmed first.
    expect(shown()).toEqual(["fx-1", "fx-2", "fx-3", "fx-4", "fx-5"]);
  });

  it("with no remote filter the page order is untouched", async () => {
    window.history.replaceState(null, "", "/jobs");
    h.transport = async () => page([unknownScope(1), confirmed(2)], false, 2);
    render(<JobsPage />);
    await flush();
    expect(shown()).toEqual(["fx-1", "fx-2"]);
  });
});
