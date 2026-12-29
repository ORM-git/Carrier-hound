// @vitest-environment jsdom
// Owner, 14 Dec (guest demo funnel): a guest or Free reader may use the category filter and nothing else. Every
// other filter is locked, and the lock is a button rather than a dead control.
//
// Owner, 17 Dec 2026: "wherever a paywall appears, take them to the pricing page". So a locked tap no longer draws
// the upgrade screen over the feed; it sends the reader to /pricing with this feed as the way back. The lock is
// still tappable, the category filter is still the one free filter, and the tap still filters nothing.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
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
  "All filters: Pro feature",
];

const PRICING_FOR_THE_FEED = "/pricing?next=%2Fjobs";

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

describe("a Free reader's filters: category only, every other tap goes to the pricing page", () => {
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

  it("desktop: a locked filter tap goes to the pricing page, filters nothing, and draws no paywall over the feed", async () => {
    await mount();
    const before = h.calls.length;
    fireEvent.click(screen.getByRole("button", { name: "Country filter: Pro feature" }));
    await flush();
    // The feed itself is the way back once a plan is confirmed.
    expect(h.router.push).toHaveBeenCalledWith(PRICING_FOR_THE_FEED);
    // The old in-place upgrade screen is gone, not merely hidden behind the navigation.
    expect(screen.queryByTestId("locked-filter-paywall")).toBeNull();
    // Opening the pricing page is not a filter: the feed was not re-requested.
    expect(h.calls.length).toBe(before);
  });

  it("desktop: the return path keeps the filters the reader had set", async () => {
    await mount("/jobs?search=designer&remote=true");
    fireEvent.click(screen.getByRole("button", { name: "Country filter: Pro feature" }));
    await flush();
    // The return path is the reader's own URL, and the page now names a work model once (main, 29 Dec 2026): the
    // legacy `remote=true` it arrived with is normalized to `workModel=remote` by the sync effect, so that is what the
    // reader comes back to. The filters themselves are unchanged - this is the same one filter, spelled once.
    expect(h.router.push).toHaveBeenCalledWith(
      `/pricing?next=${encodeURIComponent("/jobs?search=designer&workModel=remote")}`,
    );
  });

  it("desktop: the category chip is the one filter that still opens its own control", async () => {
    await mount();
    fireEvent.click(screen.getByRole("button", { name: /^Job category filter:/ }));
    // The picker opens on the chip itself: no lock, no navigation. (Choosing a category and the request it sends is
    // already pinned by jobFilterBar.test.tsx and jobFunctionPicker.test.tsx; this case is about the lock.)
    expect(screen.getByRole("dialog", { name: "Filter by Job Category" })).toBeTruthy();
    expect(h.router.push).not.toHaveBeenCalled();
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
    expect(h.router.push).toHaveBeenCalledWith(PRICING_FOR_THE_FEED);
    expect(screen.queryByTestId("locked-filter-paywall")).toBeNull();
  });

  it("phone: the sheet opens with the category live and every other field a lock that goes to the pricing page", async () => {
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
    expect(h.router.push).toHaveBeenCalledWith(PRICING_FOR_THE_FEED);
    expect(h.calls.length).toBe(before);
  });

  it("an unknown plan draws no lock at all, and the filters stay usable", async () => {
    h.proDefinitive = false; // the billing read never answers definitively
    await mount();
    // Nothing locked while the plan is unread: a lock that unlocks by itself is its own wrong claim.
    for (const name of LOCKED_CHIPS) expect(screen.queryByRole("button", { name })).toBeNull();
    expect((screen.getByRole("button", { name: /^Location filter:/ }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("a Pro reader keeps every filter, with no lock and no navigation", async () => {
    h.isPro = true;
    await mount();
    for (const name of LOCKED_CHIPS) expect(screen.queryByRole("button", { name })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Country|^Location filter:/ }));
    await flush();
    expect(h.router.push).not.toHaveBeenCalled();
  });
});
