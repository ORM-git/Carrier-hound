// @vitest-environment jsdom
// 22 Dec 2026, owner: "Category filter kuch karta hi nahi, route param drop kar deta he". The Job Function picker went
// live with its pick dropped by the page: Confirm cleared the old category and stored nothing, and a URL that named a
// pick was stripped on load. These cells drive the page and read the request it issues.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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
vi.mock("@/components/jobs/useJobFunctionCatalog", () => ({
  useJobFunctionCatalog: () => ({
    loading: false,
    enabled: true,
    categories: [{ category: "Sales", jobs: 9, sections: [{ section: "Inside Sales", jobs: 9, pills: [{ pill: "Account Executive, SMB", jobs: 4 }] }] }],
  }),
}));

import JobsPage from "@/app/jobs/page";

const lastCall = () => h.calls[h.calls.length - 1];
const query = () => new URLSearchParams(window.location.search);

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  localStorage.clear();
  sessionStorage.clear();
  window.history.replaceState(null, "", "/jobs");
  h.user = { id: "fx-pro", email: "pro@example.invalid" };
  h.isPro = true;
  h.proDefinitive = true;
  h.desktop = true;
  h.router.replace.mockImplementation((u: string) => window.history.replaceState(null, "", u));
  h.transport = async () => page([fixtureJob(1)], false, 1);
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/jobs");
});

describe("a job function pick reaches the feed", () => {
  it("confirming a category in the bar refetches with it, writes the URL, and removing the chip clears both", async () => {
    render(<JobsPage />);
    await flush();
    await waitFor(() => expect(h.calls.length).toBeGreaterThan(0));

    fireEvent.click(screen.getByRole("button", { name: "Job category filter: All" }));
    const dialog = screen.getByRole("dialog", { name: "Filter by Job Category" });
    fireEvent.click(within(dialog).getByRole("button", { name: /^Sales/ }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Confirm" }));

    await waitFor(() => expect(lastCall().jobFunctionCategory).toBe("Sales"));
    await waitFor(() => expect(query().get("jobFunctionCategory")).toBe("Sales"));
    expect(screen.getByRole("button", { name: "Job category filter: Sales" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Remove category filter Sales" }));
    await waitFor(() => expect(lastCall().jobFunctionCategory || "").toBe(""));
    await waitFor(() => expect(query().has("jobFunctionCategory")).toBe(false));
  });

  it("a URL that names a pick keeps it and asks for it", async () => {
    const wanted = { jobFunctionCategory: "Sales", jobFunctionSection: "Inside Sales", jobFunctionPill: "Account Executive, SMB" };
    window.history.replaceState(null, "", `/jobs?${new URLSearchParams(wanted)}`);
    render(<JobsPage />);
    await flush();
    await waitFor(() => expect(lastCall()).toMatchObject(wanted));
    expect(Object.fromEntries(query())).toMatchObject(wanted);
  });
});
