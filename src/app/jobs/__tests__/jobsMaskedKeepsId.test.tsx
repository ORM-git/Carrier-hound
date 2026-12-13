// @vitest-environment jsdom
// 12 Dec: a single-job read used to answer a bare null for both "the server withheld this row" and "no such job".
// The detail view called both missing, so a withheld job rendered as a 404-shaped state and the id was cleared
// from the URL. A masked read must keep the id and must not claim the job is missing; only a definitive
// not-found may clear it.
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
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

const settle = () => waitFor(() => expect(screen.queryByText("Loading Positions...")).toBeNull(), { timeout: 10000 });

beforeEach(() => {
  resetHarness();
  installBrowserStandIns();
  localStorage.clear();
  sessionStorage.clear();
  h.isPro = true;
  h.transport = async ({ page: p }: any) => page([fixtureJob(1), fixtureJob(2)], true);
});
afterEach(() => cleanup());

describe("a withheld job read keeps the reader's place", () => {
  it("masked: the id stays in the URL and the job is not called missing", async () => {
    h.byId = async () => null;
    h.byIdMasked = true;
    window.history.replaceState(null, "", "/jobs?id=fixture-job-1");
    render(<JobsPage />);
    await flush();
    await settle();
    await act(async () => { await Promise.resolve(); });
    // The sync effect is what drops the id; on a withheld read it must never be asked to.
    const droppedId = h.router.replace.mock.calls.some(([url]) => !String(url).includes("id=fixture-job-1"));
    expect(droppedId).toBe(false);
    expect(screen.queryByText(/not found|no longer available/i)).toBeNull();
  });
});
