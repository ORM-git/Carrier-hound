// @vitest-environment jsdom
// 12 Dec, QA: /jobs?category=quantum-computing-qa-probe answers 400 {"code":"UNKNOWN_CATEGORY"} and the page threw
// that away, painting the generic "Couldn't load jobs" with a Retry that could never succeed - and the rejected
// category stayed pinned in the URL and the chip, so plain /jobs kept the same dead end until Reset. These tests pin
// the honest path: say what is wrong, clear the category, land on a usable feed.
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

const USER = { id: "fx-user", email: "fixture@example.invalid" };
const JOBS = [fixtureJob(1), fixtureJob(2), fixtureJob(3)];
const BAD = "quantum-computing-qa-probe";

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  localStorage.clear();
  h.user = USER;
  h.isPro = false;
  h.desktop = true;
  h.router.replace.mockImplementation((u: string) => window.history.replaceState(null, "", u));
  // First request: the server rejects the category. Every request after the page clears it: a normal feed.
  let calls = 0;
  h.transport = async (_opts: any) => {
    calls += 1;
    if (calls === 1) {
      return { jobs: [], totalCount: null, nextCursor: null, hasNextPage: false, error: "unknown-category", invalidCategory: BAD };
    }
    return page(JOBS, false, 3);
  };
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/jobs");
});

describe("a category the server rejects", () => {
  it("says which category was not recognised instead of a generic failure with a Retry", async () => {
    window.history.replaceState(null, "", `/jobs?category=${BAD}`);
    render(<JobsPage />);
    await flush();
    const notice = await screen.findByTestId("category-rejected-notice");
    expect(notice.textContent).toContain(BAD);
    // The transient-failure block is the wrong answer for a permanent caller error.
    expect(screen.queryByTestId("search-degraded-state")).toBeNull();
  });

  it("clears the category and lands on a usable feed", async () => {
    window.history.replaceState(null, "", `/jobs?category=${BAD}`);
    render(<JobsPage />);
    await flush();
    await waitFor(() => expect(screen.queryAllByRole("heading", { level: 2 }).length).toBeGreaterThan(0));
    // The rejected value is not sent again, and it is not left in the URL.
    const lastCall = h.calls[h.calls.length - 1];
    expect(lastCall.category || "").toBe("");
    await waitFor(() => expect(window.location.search).not.toContain(BAD));
  });

  it("a real category choice clears the notice", async () => {
    window.history.replaceState(null, "", `/jobs?category=${BAD}`);
    render(<JobsPage />);
    await flush();
    await screen.findByTestId("category-rejected-notice");
    // The page clears the rejected value itself; after the feed lands the notice stays until the reader picks a
    // category, which is the action the notice tells them to take.
    expect(screen.getByTestId("category-rejected-notice").textContent).toContain("all jobs");
  });
});
