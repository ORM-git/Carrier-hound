// @vitest-environment jsdom
// Saved onboarding priorities (dashed chips on the filter bar) must also appear in the Current filters
// panel - labelled "(saved)" - so the panel never claims "No filters applied" while the bar shows them.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, within } from "@testing-library/react";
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

const JOBS = [fixtureJob(1, { type: "full-time", remote: true, location: "Remote" })];
const PREFS = { countryCode: "IN", employmentTypes: ["full-time"], workModels: ["remote"] };

async function mount(url: string) {
  window.history.replaceState(null, "", url);
  const view = render(<JobsPage />);
  await act(async () => { await flush(); });
  return view;
}
const panel = () => {
  const section = screen.getByText("Current filters").closest("section");
  if (!section) throw new Error("Current filters panel not found");
  return within(section as HTMLElement);
};

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  h.desktop = true;
  localStorage.clear();
  sessionStorage.clear();
  h.user = { id: "u1", email: "u1@example.com" };
  h.prefs = PREFS;
  h.transport = async () => page(JOBS, false, JOBS.length);
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/jobs");
});

describe("Current filters panel lists filters that arrive in the URL (#1511)", () => {
  it("lists min salary and source from the URL instead of 'No filters applied'", async () => {
    h.user = null;
    await mount("/jobs?salaryMin=100000&sourceType=ats");
    const p = panel();
    expect(p.queryByText(/No filters applied/)).toBeNull();
    expect(p.getByText("Min salary")).toBeTruthy();
    expect(p.getByText("$100k+")).toBeTruthy();
    expect(p.getByText("Source")).toBeTruthy();
    expect(p.getByText("Direct Portals")).toBeTruthy();
  });
});

describe("Current filters panel lists saved preferences", () => {
  it("shows saved country, job type and work model instead of 'No filters applied'", async () => {
    await mount("/jobs");
    const p = panel();
    expect(p.queryByText(/No filters applied/)).toBeNull();
    expect(p.getByText("Country (saved)")).toBeTruthy();
    expect(p.getByText("IN")).toBeTruthy();
    expect(p.getByText("Job type (saved)")).toBeTruthy();
    expect(p.getByText("Full-time")).toBeTruthy();
    expect(p.getByText("Work model (saved)")).toBeTruthy();
    expect(p.getByText("Remote anywhere")).toBeTruthy();
  });

  it("keeps 'No filters applied' when there is nothing saved and nothing explicit", async () => {
    h.prefs = {};
    await mount("/jobs");
    const p = panel();
    expect(p.getByText(/No filters applied\. Showing all listings in this tab\./)).toBeTruthy();
    expect(p.queryByText(/\(saved\)/)).toBeNull();
  });

  it("shows no saved rows for a signed-out visitor", async () => {
    h.user = null;
    await mount("/jobs");
    const p = panel();
    expect(p.getByText(/No filters applied/)).toBeTruthy();
    expect(p.queryByText(/\(saved\)/)).toBeNull();
  });

  it("an explicit filter replaces its saved row; the country is never listed twice", async () => {
    await mount("/jobs?country=IN");
    const p = panel();
    expect(p.queryByText("Country (saved)")).toBeNull();
    expect(p.getByText("Country")).toBeTruthy();
    expect(p.getAllByText("IN")).toHaveLength(1);
    // untouched saved controls stay listed
    expect(p.getByText("Job type (saved)")).toBeTruthy();
    expect(p.getByText("Work model (saved)")).toBeTruthy();
  });
});
