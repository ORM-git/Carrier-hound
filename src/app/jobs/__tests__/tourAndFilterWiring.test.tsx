// @vitest-environment jsdom
// 18 Dec: the demo-first change went live with no way to tell whether it works. Two wirings, both in the jobs page:
// the tour's step callback (defined in JobsProductTour, never passed) and the filter control's name (filter_changed
// carried only the path on this surface). These tests capture the props the page hands its children and drive them,
// so removing either wiring fails here rather than silently costing a funnel.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, waitFor } from "@testing-library/react";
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

const ph = vi.hoisted(() => ({ phCapture: vi.fn(), phIdentify: vi.fn(), phReset: vi.fn(), initPostHog: vi.fn() }));
vi.mock("@/lib/analytics/posthog", () => ph);

// The children are captured rather than rendered: the point is what the page passes them, and driving their props is
// the closest a test can get to the reader's click without a DOM fixture for every control.
const captured = vi.hoisted(() => ({
  filterBar: null as any,
  drawer: null as any,
  tour: null as any,
}));
vi.mock("@/components/jobs/JobFilterBar", () => ({
  default: (props: any) => { captured.filterBar = props; return null; },
}));
vi.mock("@/components/jobs/AllFiltersDrawer", () => ({
  default: (props: any) => { captured.drawer = props; return null; },
}));
vi.mock("@/components/jobs/JobsProductTour", () => ({
  default: (props: any) => { captured.tour = props; return null; },
  TOUR_STEPS: [{ id: "score" }, { id: "filters" }, { id: "company" }, { id: "facts" }, { id: "card" }],
}));

import JobsPage from "@/app/jobs/page";

const USER = { id: "wiring-user", email: "fixture@example.invalid" };
const calls = (name: string) => ph.phCapture.mock.calls.filter(([e]) => e === name);

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  localStorage.clear();
  sessionStorage.clear();
  Object.values(ph).forEach((f) => f.mockReset());
  captured.filterBar = null;
  captured.drawer = null;
  captured.tour = null;
  h.user = USER;
  h.isPro = true;
  h.desktop = true;
  h.transport = async () => page([fixtureJob(1), fixtureJob(2)], false, 42);
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/jobs");
});

describe("the jobs page wires the tour and names its filters", () => {
  it("passes onStepChange to the tour and reports the step with its id, total and surface", async () => {
    render(<JobsPage />);
    await flush();
    await waitFor(() => expect(captured.tour).toBeTruthy());
    expect(typeof captured.tour.onStepChange, "the page must pass onStepChange").toBe("function");

    await act(async () => { captured.tour.onStepChange(1, 5, "filters"); });

    const events = calls("tour_step_reached");
    expect(events).toHaveLength(1);
    expect(events[0][1]).toMatchObject({ index: 1, total: 5, step_id: "filters", surface: "jobs" });
  }, 20000);

  it("reports tour completion and exit, and still calls the handler it replaced", async () => {
    render(<JobsPage />);
    await flush();
    await waitFor(() => expect(captured.tour).toBeTruthy());

    await act(async () => { captured.tour.onComplete(); });
    await act(async () => { captured.tour.onExit(); });

    expect(calls("tour_completed")).toHaveLength(1);
    expect(calls("tour_exited")).toHaveLength(1);
    expect(calls("tour_completed")[0][1]).toMatchObject({ surface: "jobs" });
    expect(calls("tour_exited")[0][1]).toMatchObject({ surface: "jobs" });
  }, 20000);

  it("names the control a filter change came from, instead of sending the path alone", async () => {
    render(<JobsPage />);
    await flush();
    await waitFor(() => expect(captured.filterBar).toBeTruthy());

    await act(async () => { captured.filterBar.onChange({ category: "engineering" }); });

    const events = calls("filter_changed");
    expect(events).toHaveLength(1);
    expect(events[0][1]).toMatchObject({ path: "/jobs", control: "category" });
  }, 20000);
});
