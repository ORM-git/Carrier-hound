// @vitest-environment jsdom
// Owner, 10 Dec: a company filter from a non-Pro caller is a paywall, not a blank feed. The routes and the service
// mapping are pinned in their own suites; this pins the page branch that consumes the signal, so a refactor cannot
// bring the empty state back while every other test stays green.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { flush, h, installBrowserStandIns, page, resetHarness } from "./jobsHarness";

vi.mock("@/lib/jobs/service", async () => (await import("./jobsHarness")).jobsServiceMock());
vi.mock("@/lib/auth/session", async () => (await import("./jobsHarness")).sessionMock());
vi.mock("@/lib/billing/subscription", async () => (await import("./jobsHarness")).billingMock());
vi.mock("@/lib/tracker/storage", async () => (await import("./jobsHarness")).trackerMock());
vi.mock("@/lib/resume/storage", async () => (await import("./jobsHarness")).resumeStorageMock());
vi.mock("next/navigation", async () => (await import("./jobsHarness")).navigationMock());
vi.mock("@/lib/analytics/funnel", async () => (await import("./jobsHarness")).funnelMock());
vi.mock("@/lib/supabase/client", async () => (await import("./jobsHarness")).supabaseClientMock());
vi.mock("react-toastify", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn() }) }));

// ProUpgradeScreen is written for Next's automatic JSX runtime and has no React import of its own; vitest's esbuild
// transform is the classic one, so the page's paywall branch needs React on the global before it renders.
(globalThis as any).React = React;

import JobsPage from "@/app/jobs/page";

const USER = { id: "fx-user", email: "fixture@example.invalid" };

async function mount(url = "/jobs") {
  window.history.replaceState(null, "", url);
  render(<JobsPage />);
  await flush();
}

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/jobs");
});

describe("company filter paywall (owner, 10 Dec)", () => {
  it("a gated answer renders the paywall and not the empty state", async () => {
    h.user = USER;
    h.isPro = false;
    h.transport = async () => ({
      jobs: [],
      totalCount: 0,
      hasNextPage: false,
      nextCursor: null,
      companyFilterGated: true,
    });

    await mount("/jobs?company=Acme");

    expect(screen.getByTestId("company-filter-paywall")).toBeTruthy();
    expect(screen.queryByText(/No positions/)).toBeNull();
  });

  it("an ordinary zero-match answer still renders the empty state", async () => {
    h.user = USER;
    h.isPro = false;
    h.transport = async () => page([], false, 0);

    await mount("/jobs");

    expect(screen.queryByTestId("company-filter-paywall")).toBeNull();
    expect(screen.getByText(/No positions/)).toBeTruthy();
  });
});
