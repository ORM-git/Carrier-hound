// @vitest-environment jsdom
// Owner, 11 Dec: the Pro /jobs feed waited behind auxiliary reads. The tracker is the one that hangs in production
// (its read waits on a Supabase applications query), so the feed must be issued without it and merge the answer later.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { fixtureJob, flush, h, installBrowserStandIns, page, resetHarness } from "./jobsHarness";

vi.hoisted(() => {
  // Deliberately far above the assertion window. At 250ms the cap itself opened the gate, so the test passed whether
  // or not the feed waited for the tracker - QA moved the gate behind the tracker read on main and this stayed green.
  // At 60s the cap cannot be what opens the gate: only the feed not waiting on the tracker can.
  process.env.JOBS_CONTEXT_CAP_MS = "60000";
});

vi.mock("@/lib/jobs/service", async () => (await import("./jobsHarness")).jobsServiceMock());
vi.mock("@/lib/auth/session", async () => (await import("./jobsHarness")).sessionMock());
vi.mock("@/lib/billing/subscription", async () => (await import("./jobsHarness")).billingMock());
// The tracker read never settles, like the applications query that held the page.
vi.mock("@/lib/tracker/storage", async () => {
  const actual = await vi.importActual<typeof import("@/lib/tracker/storage")>("@/lib/tracker/storage");
  return { ...actual, getTrackedApplications: () => new Promise(() => {}) };
});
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

describe("feed is not gated on the tracker", () => {
  it("issues the feed request while the tracked-applications read is still pending", async () => {
    h.user = USER;
    h.isPro = true;
    h.transport = async () => page([fixtureJob(1)], true, 1);

    window.history.replaceState(null, "", "/jobs");
    const started = Date.now();
    render(<JobsPage />);
    await flush();

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 600));
    });
    await flush();
    const elapsed = Date.now() - started;

    // The tracker read never settles and the bootstrap cap is 60s, so a page-1 call this early can only come from a
    // feed that does not wait for the tracker. Later calls are the prefetch of pages 2 and 3, the feed's own
    // behaviour.
    expect(elapsed).toBeLessThan(5000);
    expect(h.calls.length).toBeGreaterThan(0);
    expect(h.calls[0]).toMatchObject({ page: 1, isPro: true });
  });
});
