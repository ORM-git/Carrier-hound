// @vitest-environment jsdom
// Owner decision, 14 Dec: the empty state must name every filter that is actually narrowing the list, salary
// included. It used to say "search keyword, work model, or level" whatever was set, so a reader whose list was
// emptied by a Min Salary floor was pointed at three filters that were not the cause.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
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

import JobsPage from "@/app/jobs/page";

async function mount(url: string) {
  window.history.replaceState(null, "", url);
  render(<JobsPage />);
  await act(async () => { await flush(); });
  await act(async () => { await flush(); });
}

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  h.desktop = true;
  localStorage.clear();
  sessionStorage.clear();
  h.user = { id: "empty-copy-user", email: "fixture@example.invalid" };
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/jobs");
});

describe("the empty state names the filters that are actually narrowing", () => {
  it("names the minimum salary, and does not blame work model or level", async () => {
    h.transport = async () => page([], false, 0);
    await mount("/jobs?salaryMin=50000");

    expect(screen.getByText("No positions match your active filters")).toBeTruthy();
    const advice = screen.getByText(/Try adjusting your/);
    expect(advice.textContent).toContain("minimum salary");
    expect(advice.textContent).not.toContain("work model");
    expect(advice.textContent).not.toContain("level");
  });

  it("names the keyword and the salary when both are set", async () => {
    h.transport = async () => page([], false, 0);
    await mount("/jobs?search=analyst&salaryMin=50000");
    // The search box is debounced by 300ms before it becomes the query the page names.
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 350)); });
    await act(async () => { await flush(); });

    const advice = screen.getByText(/Try adjusting your/);
    expect(advice.textContent).toContain("search keyword");
    expect(advice.textContent).toContain("minimum salary");
  });

  it("names the city the location filter was set to (17 Dec)", async () => {
    // Measured live 17 Dec: /jobs?location=Port Blair&country=US rendered "Try adjusting your location or country
    // filters" with the city sitting in the chip. The sentence names it now.
    h.transport = async () => page([], false, 0);
    await mount("/jobs?location=Port%20Blair&country=US");

    const advice = screen.getByText(/Try adjusting your/);
    expect(advice.textContent).toContain("location (Port Blair)");
  });

  it("names a work model when that is what is set", async () => {
    h.transport = async () => page([], false, 0);
    await mount("/jobs?workModel=hybrid");

    const advice = screen.getByText(/Try adjusting your/);
    expect(advice.textContent).toContain("work model");
    expect(advice.textContent).not.toContain("minimum salary");
  });
});
