// @vitest-environment jsdom
// Bug: a 429 came back as error "rate_limited", the page only mapped "degraded", so with zero rows it
// rendered "No positions currently found" - telling the user the list was empty when the server had
// only said slow down. This mounts the real /jobs page on a fixture transport that answers that way.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { flush, h, installBrowserStandIns, resetHarness } from "./jobsHarness";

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

async function mount(url: string) {
  window.history.replaceState(null, "", url);
  render(<JobsPage />);
  await flush();
}

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  h.desktop = true;
  h.user = { id: "u-rate-limited", email: "rate-limited@test.local" };
  localStorage.clear();
  sessionStorage.clear();
  h.transport = async () => ({
    jobs: [],
    totalCount: 0,
    hasNextPage: false,
    nextCursor: null,
    isDegraded: false,
    error: "rate_limited",
  });
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/jobs");
});

describe("a rate-limited feed answer", () => {
  it("shows the temporary-issue state and never claims the list is empty", async () => {
    await mount("/jobs?tab=recommended");
    expect(screen.queryByText(/No positions currently found/)).toBeNull();
    expect(screen.getByTestId("search-degraded-state")).toBeTruthy();
    expect(screen.getByText(/temporary issue querying the jobs directory/i)).toBeTruthy();
    expect(screen.getByRole("button", { name: /Retry/i })).toBeTruthy();
  });
});
