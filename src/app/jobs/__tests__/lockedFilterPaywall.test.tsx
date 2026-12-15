// @vitest-environment jsdom
// Owner, 14 Dec (guest demo funnel): a guest or Free reader may use the category filter and nothing else. Every
// other filter is locked, the lock is a button rather than a dead control, and its tap opens the paywall the page
// already shows for a locked job (ProUpgradeScreen). The same tap has to land the same way on every width: the
// desktop bar, the phone sheet and the 640-767px sheet.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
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

const JOBS = [fixtureJob(1), fixtureJob(2), fixtureJob(3)];

const LOCKED_CHIPS = [
  "Country filter: Pro feature",
  "Level filter: Pro feature",
  "Job type filter: Pro feature",
  "Work model filter: Pro feature",
  "Date posted filter: Pro feature",
  "Experience filter: Pro feature",
  "Min Salary filter: Pro feature",
  "Source filter: Pro feature",
  "Company filter: Pro feature",
  "Hidden Jobs: Pro feature",
  "All filters: Pro feature",
];

async function mount(url = "/jobs") {
  window.history.replaceState(null, "", url);
  const view = render(<JobsPage />);
  await flush();
  return view;
}

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  h.isPro = false;
  h.proDefinitive = true;
  h.desktop = true;
  localStorage.clear();
  sessionStorage.clear();
  h.transport = async () => page(JOBS, false, JOBS.length);
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/jobs");
});

describe("a Free reader's filters: category only, every other tap opens the paywall", () => {
  it("desktop: each other filter is a lock that can be tapped, not a disabled control", async () => {
    await mount();
    for (const name of LOCKED_CHIPS) {
      const el = screen.getByRole("button", { name }) as HTMLButtonElement;
      expect(el.disabled, `${name} must stay tappable`).toBe(false);
    }
    // The one filter a Free reader keeps: Function/Role.
    const category = screen.getByRole("button", { name: /^Job category filter:/ }) as HTMLButtonElement;
    expect(category.disabled).toBe(false);
  });

  it("desktop: a locked filter tap opens the paywall and filters nothing; Back returns to the feed", async () => {
    await mount();
    const before = h.calls.length;
    fireEvent.click(screen.getByRole("button", { name: "Country filter: Pro feature" }));
    await flush();
    const paywall = screen.getByTestId("locked-filter-paywall");
    expect(within(paywall).getByText("Unlock all filters")).toBeTruthy();
    // The paywall names the filter that was tapped, and says category stays free.
    expect(within(paywall).getByText(/Category is free\. Country/)).toBeTruthy();
    // Opening the paywall is not a filter: the feed was not re-requested.
    expect(h.calls.length).toBe(before);
    fireEvent.click(within(paywall).getByRole("button", { name: "Back to all jobs" }));
    await flush();
    expect(screen.queryByTestId("locked-filter-paywall")).toBeNull();
    expect(screen.getByRole("button", { name: /^Job category filter:/ })).toBeTruthy();
  });

  it("desktop: the paywall's own Back to jobs closes it, because the page it points at is the page it is drawn on", async () => {
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "Country filter: Pro feature" }));
    await flush();
    const paywall = screen.getByTestId("locked-filter-paywall");
    // Live 15 Dec: this control was a link to /jobs while the reader was already on /jobs, so the click replaced the
    // history entry with the same URL and the paywall stayed exactly where it was. The card also covers the
    // "Back to all jobs" button above it, so the dead link was the only way out a reader could reach.
    fireEvent.click(within(paywall).getByRole("button", { name: "Back to jobs" }));
    await flush();
    expect(screen.queryByTestId("locked-filter-paywall")).toBeNull();
    expect(screen.getByRole("button", { name: /^Job category filter:/ })).toBeTruthy();
  });

  it("desktop: the category chip is the one filter that still opens its own control", async () => {
    await mount();
    fireEvent.click(screen.getByRole("button", { name: /^Job category filter:/ }));
    // The picker opens on the chip itself: no paywall, no lock. (Choosing a category and the request it sends is
    // already pinned by jobFilterBar.test.tsx and jobFunctionPicker.test.tsx; this case is about the lock.)
    expect(screen.getByRole("dialog", { name: "Filter by Job Category" })).toBeTruthy();
    expect(screen.queryByTestId("locked-filter-paywall")).toBeNull();
  });

  it("phone, signed in: the same sheet and the same locks, not the preferences editor", async () => {
    // Measured on live 15 Dec: a signed-in Free reader's Filters tap opened the preferences editor, which has no locks -
    // Job type = Contract saved, the badge went 2 to 3, the feed filtered, no paywall - while the same eight fields are
    // Pro on desktop. The tap now opens the sheet that already draws them.
    h.desktop = false;
    h.user = { id: "phone-free", email: "phone-free@fixture.test" };
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "Open filter settings" }));
    await flush();

    expect(screen.getByRole("button", { name: "Job type: Pro feature" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Job type: Pro feature" }));
    await flush();
    expect(screen.getByTestId("locked-filter-paywall")).toBeTruthy();
  });

  it("phone: the sheet opens with the category live and every other field a lock that opens the paywall", async () => {
    h.desktop = false;
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "Open filter settings" }));
    await flush();

    // The category picker is the one control that still works on this sheet.
    expect(document.querySelector('[data-picker-trigger="category"]')).toBeTruthy();

    for (const name of [
      "Job type: Pro feature",
      "Work model: Pro feature",
      "Country: Pro feature",
      "City or specific area: Pro feature",
      "Experience level: Pro feature",
      "Date posted: Pro feature",
      "Company: Pro feature",
      "Job source: Pro feature",
    ]) {
      expect(screen.getByRole("button", { name }), `${name} must be drawn locked`).toBeTruthy();
    }

    const before = h.calls.length;
    fireEvent.click(screen.getByRole("button", { name: "Job type: Pro feature" }));
    await flush();
    expect(screen.getByTestId("locked-filter-paywall")).toBeTruthy();
    expect(h.calls.length).toBe(before);
  });

  it("an unknown plan draws no lock at all, and the filters stay usable", async () => {
    h.proDefinitive = false; // the billing read never answers definitively
    await mount();
    // Nothing locked while the plan is unread: a lock that unlocks by itself is its own wrong claim.
    for (const name of LOCKED_CHIPS) expect(screen.queryByRole("button", { name })).toBeNull();
    expect((screen.getByRole("button", { name: /^Location filter:/ }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("a Pro reader keeps every filter, with no lock and no paywall", async () => {
    h.isPro = true;
    await mount();
    for (const name of LOCKED_CHIPS) expect(screen.queryByRole("button", { name })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Country|^Location filter:/ }));
    await flush();
    expect(screen.queryByTestId("locked-filter-paywall")).toBeNull();
  });
});
