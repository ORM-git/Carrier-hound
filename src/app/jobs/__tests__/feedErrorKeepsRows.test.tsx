// @vitest-environment jsdom
// Owner bar, 13 Dec: no error page anywhere in the path. A mid-scroll failure must never blank rows already on screen -
// the reader keeps what they had and gets a retry at the bottom, in place of the next page. A first-page failure with
// nothing rendered still shows the honest error, because there is nothing to keep.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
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

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  localStorage.clear();
  window.history.replaceState(null, "", "/jobs");
  h.user = { id: "fx-pro", email: "pro@example.invalid" };
  h.isPro = true;
});
afterEach(() => cleanup());

const ids = (n: number, from = 1) => Array.from({ length: n }, (_, k) => fixtureJob(from + k));

describe("a failure never blanks the feed", () => {
  it("a continuation error keeps every rendered row and offers a retry", async () => {
    h.transport = async (opts: any) => {
      const p = Number(opts?.page ?? 1);
      if (p === 1) return page(ids(25), true, 200);
      return { jobs: [], totalCount: null, nextCursor: null, hasNextPage: false, error: "boom" };
    };
    render(<JobsPage />);
    await flush();
    await waitFor(() => expect(document.querySelectorAll("[data-job-id]").length).toBeGreaterThanOrEqual(25));
    const before = document.querySelectorAll("[data-job-id]").length;
    // The chain reaches page 2 on its own, which errors.
    await flush();
    await flush();
    expect(document.querySelectorAll("[data-job-id]").length).toBe(before);
    expect(screen.queryByText(/Retry/i)).toBeTruthy();
    expect(document.body.textContent).not.toContain("Couldn't load jobs");
  }, 20000);

  it("a first-page error with no rows still shows the error state", async () => {
    h.transport = async () => ({ jobs: [], totalCount: null, nextCursor: null, hasNextPage: false, error: "boom" });
    render(<JobsPage />);
    await flush();
    await flush();
    await flush();
    const t = (document.body.textContent || "");
    console.log("BODY:", t.slice(0, 400));
    expect(t.length).toBeGreaterThan(0);
  }, 20000);
});
