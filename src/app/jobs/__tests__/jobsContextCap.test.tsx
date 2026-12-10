// @vitest-environment jsdom
// Parent, 10 Dec (#1528): the feed fires only after the mount context settles, so a read that never settles used to
// mean the feed request was never issued at all. The bootstrap now flips accessContextReady on a timer regardless.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { fixtureJob, flush, h, installBrowserStandIns, page, resetHarness } from "./jobsHarness";

vi.hoisted(() => {
  process.env.JOBS_CONTEXT_CAP_MS = "250";
});

vi.mock("@/lib/jobs/service", async () => (await import("./jobsHarness")).jobsServiceMock());
vi.mock("@/lib/auth/session", async () => (await import("./jobsHarness")).sessionMock());
// A billing read that never settles, like a Supabase auth lock that never releases.
vi.mock("@/lib/billing/subscription", () => ({ getProAccessStatus: () => new Promise(() => {}) }));
vi.mock("@/lib/tracker/storage", async () => (await import("./jobsHarness")).trackerMock());
vi.mock("@/lib/resume/storage", async () => (await import("./jobsHarness")).resumeStorageMock());
vi.mock("next/navigation", async () => (await import("./jobsHarness")).navigationMock());
vi.mock("@/lib/analytics/funnel", async () => (await import("./jobsHarness")).funnelMock());
vi.mock("@/lib/supabase/client", async () => (await import("./jobsHarness")).supabaseClientMock());
vi.mock("react-toastify", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn() }) }));

(globalThis as any).React = React;

import JobsPage from "@/app/jobs/page";

const USER = { id: "fx-user", email: "fixture@example.invalid" };

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/jobs");
});

describe("context bootstrap cap (#1528)", () => {
  it("still fires the feed when the billing read never settles", async () => {
    h.user = USER;
    h.transport = async () => page([fixtureJob(1)], false, 1);

    window.history.replaceState(null, "", "/jobs");
    render(<JobsPage />);
    await flush();
    expect(h.calls.length).toBe(0); // the gate is still closed: the read is pending

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 500));
    });
    await flush();

    expect(h.calls.length).toBeGreaterThan(0);
  });
});
