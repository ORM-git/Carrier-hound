// @vitest-environment jsdom
// A billing answer that has not landed is not "Free". While the read is non-definitive the /jobs feed
// must not mask salary and location, and the detail's Apply must not send a paying user to the paywall.
// Before this, isPro=false from an unknown read painted the whole feed in the free shape (blurred salary,
// lock icons) and the detail Apply opened the upgrade paywall.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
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
  sessionStorage.clear();
  h.user = { id: "u-unknown-plan", email: "payer@example.invalid" };
  h.transport = async () => page([fixtureJob(1)], false);
  h.byId = async () => fixtureJob(1);
});
afterEach(cleanup);

describe("a non-definitive billing read is not Free on /jobs", () => {
  it("the feed keeps salary and location visible instead of the locked free shape", async () => {
    h.isPro = false;
    h.proDefinitive = false;
    window.history.replaceState(null, "", "/jobs");
    render(<JobsPage />);
    await flush();

    expect(screen.getAllByRole("heading", { name: "Fixture Analyst 1" }).length).toBeGreaterThan(0);
    expect(screen.queryAllByLabelText("Salary locked")).toHaveLength(0);
    expect(screen.getAllByText("₹12L - ₹18L").length).toBeGreaterThan(0);
  });

  it("the detail Apply does not open the upgrade paywall", async () => {
    h.isPro = false;
    h.proDefinitive = false;
    window.history.replaceState(null, "", "/jobs?jobId=fx-1");
    render(<JobsPage />);
    await flush();

    await waitFor(() => expect(screen.getByRole("heading", { name: "Fixture Analyst 1" })).toBeTruthy());
    // The unlocked shape: a real link to the employer's apply URL, not a locked button.
    const applyLink = screen
      .getAllByRole("link", { name: /^Apply$/i })
      .find((a) => a.getAttribute("href") === "https://careers.fixture-1.invalid/apply");
    expect(applyLink).toBeTruthy();
    fireEvent.click(applyLink!);
    await flush();

    expect(screen.queryByText("Upgrade to Career Monke Pro")).toBeNull();
    expect(screen.queryByTestId("job-tap-upgrade-screen")).toBeNull();
  });

  it("a definitive Free answer still locks the feed", async () => {
    h.isPro = false;
    h.proDefinitive = true;
    window.history.replaceState(null, "", "/jobs");
    render(<JobsPage />);
    await flush();

    expect(screen.getAllByRole("heading", { name: "Fixture Analyst 1" }).length).toBeGreaterThan(0);
    expect(screen.getAllByLabelText("Salary locked").length).toBeGreaterThan(0);
  });
});
