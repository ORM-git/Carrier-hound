// @vitest-environment jsdom
// Live walk, 23 Dec 2026, 390px: with a Part-time filter applied the feed showed no Active row and the Filters button
// carried no count, so a sighted phone reader could not tell a filtered list from an unfiltered one without opening the
// sheet. The button's badge was counting the reader's SAVED PREFERENCES on a phone - which is not what that button
// opens (owner, 15 Dec: the phone's Filters tap opens the filter sheet for everyone) - so an applied filter counted 0.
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
import type { LiveJob } from "@/lib/jobs/service";

// A full LiveJob: the harness types the transport as LiveJob[], and a four-field row only compiles with a cast - which
// is how a fixture stops resembling what the route returns.
const JOBS: LiveJob[] = [{
  id: "j1", title: "Warehouse Associate", company: "Acme", location: "Bengaluru, India",
  type: "part-time", remote: false, date: "2026-12-22", salary: "Not disclosed",
  category: "Logistics", country: "India", directSource: false, applyUrl: "https://example.com/apply",
}];

async function mount(url: string) {
  window.history.replaceState(null, "", url);
  const view = render(<JobsPage />);
  await act(async () => { await flush(); });
  return view;
}

const filtersButton = () => screen.getByLabelText("Open filter settings");
const badge = () => filtersButton().textContent || "";

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  h.desktop = false;           // 390px: the phone layout, which is where the walk was
  localStorage.clear();
  sessionStorage.clear();
  h.user = { id: "u1", email: "u1@example.com" };
  h.isPro = true;
  h.prefs = null;
  h.transport = async () => page(JOBS, false, JOBS.length);
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/jobs");
});

describe("the phone's Filters button says whether a filter is applied", () => {
  it("carries the count for an applied filter", async () => {
    await mount("/jobs?type=part-time");
    // The button's own text is "Filters" plus the count when there is one.
    expect(badge()).toContain("1");
  });

  it("carries no count when nothing is applied", async () => {
    await mount("/jobs");
    expect(badge()).not.toMatch(/[0-9]/);
  });

  it("counts the filters even for a reader who also has saved preferences", async () => {
    // The defect: the badge counted saved preferences instead, so an applied filter read as zero for exactly the reader
    // most likely to have both.
    h.prefs = { countryCode: "IN", employmentTypes: ["full-time"], workModels: ["onsite"] };
    await mount("/jobs?type=part-time");
    expect(badge()).toContain("1");
  });
});
