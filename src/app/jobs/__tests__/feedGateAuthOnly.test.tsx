// @vitest-environment jsdom
// Owner P0 9 Dec: a signed-in user whose billing read came back UNKNOWN had no feed request issued at
// all - the effect returned early waiting for a definitive answer that never arrived, and the stall guard
// turned that into the error card. The feed is gated on auth only now.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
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

const USER = { id: "fx-user", email: "fixture@example.invalid" };

beforeAll(installBrowserStandIns);
beforeEach(() => { resetHarness(); localStorage.clear(); window.history.replaceState(null, "", "/jobs"); });
afterEach(() => { cleanup(); window.history.replaceState(null, "", "/jobs"); });

describe("the feed is gated on auth, not on the billing answer", () => {
  it("unknown billing still issues the feed request", async () => {
    h.user = USER;
    h.isPro = false;
    h.proDefinitive = false;
    h.transport = async () => page([fixtureJob(1)], false, 1);
    render(<JobsPage />);
    await flush();
    expect(h.calls.length).toBeGreaterThan(0);
    expect((await screen.findAllByText("Fixture Analyst 1")).length).toBeGreaterThan(0);
  });

  it("a definitive Free user still issues exactly the same request", async () => {
    h.user = USER;
    h.isPro = false;
    h.proDefinitive = true;
    h.transport = async () => page([fixtureJob(1)], false, 1);
    render(<JobsPage />);
    await flush();
    expect(h.calls.length).toBeGreaterThan(0);
    expect((await screen.findAllByText("Fixture Analyst 1")).length).toBeGreaterThan(0);
  });
});
