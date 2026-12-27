// @vitest-environment jsdom
// Live walk, 23 Dec 2026 (Free reader, saved preferences applied, one search term): the right-hand "Current
// filters" panel listed Country (saved) IN, Job type (saved) Full-time and Work model (saved) Onsite, while the
// "Active:" row above the results named only `Search: zzqqxxv`. Three filters were narrowing the feed and the row a
// reader looks at to see what is narrowing it did not name them. The fix is display only: the strip now carries the
// saved preferences as read-only chips, from the same derivation the panel uses.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, within } from "@testing-library/react";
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
import type { LiveJob } from "@/lib/jobs/service";

// A full LiveJob rather than the four fields the assertions read: the harness types the transport as LiveJob[], and a
// partial row would only pass by casting, which is how a fixture stops resembling what the route really returns.
const JOBS: LiveJob[] = [{
  id: "j1", title: "Warehouse Associate", company: "Acme", location: "Bengaluru, India",
  type: "full-time", remote: false, date: "2026-12-22", salary: "Not disclosed",
  category: "Logistics", country: "India", directSource: false, applyUrl: "https://example.com/apply",
}];
const PREFS = { countryCode: "IN", employmentTypes: ["full-time"], workModels: ["onsite"] };

async function mount(url: string) {
  window.history.replaceState(null, "", url);
  const view = render(<JobsPage />);
  await act(async () => { await flush(); });
  return view;
}

const strip = () => {
  const el = document.querySelector('[data-testid="active-filters-strip"]');
  if (!el) throw new Error("Active filters strip not found");
  return within(el as HTMLElement);
};

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  h.desktop = true;
  localStorage.clear();
  sessionStorage.clear();
  h.user = { id: "u1", email: "u1@example.com" };
  h.isPro = false;
  h.prefs = PREFS;
  h.transport = async () => page(JOBS, false, JOBS.length);
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/jobs");
});

describe("the Active row names every filter that is narrowing the list", () => {
  it("names the three saved preferences beside the search term", async () => {
    await mount("/jobs?search=zzqqxxv");
    const s = strip();
    expect(s.getByText("Search: zzqqxxv")).toBeTruthy();
    // Each saved preference is named on the row, in the panel's own words, so the two surfaces agree.
    expect(s.getByText("Country (saved): IN")).toBeTruthy();
    expect(s.getByText("Job type (saved): Full-time")).toBeTruthy();
    expect(s.getByText("Work model (saved): Onsite")).toBeTruthy();
  });

  it("renders the saved chips without a remove control", async () => {
    // They are not session filters: clearing the session does not clear them, so a chip that offered to remove one
    // would be a control that does nothing. Read-only is the honest shape.
    await mount("/jobs?search=zzqqxxv");
    const chip = strip().getByText("Country (saved): IN").closest("[data-testid='active-saved-filter']");
    expect(chip).toBeTruthy();
    expect(within(chip as HTMLElement).queryByRole("button")).toBeNull();
  });

  it("shows the row for saved preferences alone, with no search and no session filter", async () => {
    await mount("/jobs");
    const s = strip();
    expect(s.getByText("Country (saved): IN")).toBeTruthy();
  });

  // Owner's walk, 26 Dec: Clear all emptied the session and left the saved chips in the same row, so Clear all looked
  // broken. They stay (a session button must not erase an account setting), and the row says so before them.
  it("labels the saved chips as not cleared by Clear all", async () => {
    await mount("/jobs?search=zzqqxxv");
    const label = strip().getByTestId("active-saved-filter-label");
    expect(label.textContent).toMatch(/saved preferences/i);
    expect(label.textContent).toMatch(/not cleared by clear all/i);
  });

  it("shows no saved label when there is no saved preference on the row", async () => {
    h.prefs = null as any;
    await mount("/jobs?search=zzqqxxv");
    expect(document.querySelector('[data-testid="active-saved-filter-label"]')).toBeNull();
  });

  it("does not double-list a saved preference the reader has made explicit", async () => {
    // With country confirmed on the bar it is a session filter with its own removable chip; the panel does not list
    // it twice and neither does the row.
    await mount("/jobs?country=IN");
    const s = strip();
    expect(s.getByText("Country: IN")).toBeTruthy();
    expect(s.queryByText("Country (saved): IN")).toBeNull();
  });
});
