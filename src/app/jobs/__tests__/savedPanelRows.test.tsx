// @vitest-environment jsdom
// Saved onboarding priorities (dashed chips on the filter bar) must also appear in the Current filters
// panel - labelled "(saved)" - so the panel never claims "No filters applied" while the bar shows them.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { fixtureJob, flush, h, installBrowserStandIns, page, resetHarness } from "./jobsHarness";

const policy = vi.hoisted(() => ({ ready: true, update: vi.fn(), select: vi.fn(), refresh: vi.fn(async () => true) }));
vi.mock("@/lib/jobs/useRequiredYearsCapability", () => ({ useRequiredYearsCapability: () => ({
  ready: null, checking: false, capabilities: { industryFilter: policy.ready, companyTypeFilter: policy.ready }, refresh: policy.refresh,
}) }));
vi.mock("@/lib/jobs/service", async () => (await import("./jobsHarness")).jobsServiceMock());
vi.mock("@/lib/auth/session", async () => (await import("./jobsHarness")).sessionMock());
vi.mock("@/lib/billing/subscription", async () => (await import("./jobsHarness")).billingMock());
vi.mock("@/lib/tracker/storage", async () => (await import("./jobsHarness")).trackerMock());
vi.mock("@/lib/resume/storage", async () => (await import("./jobsHarness")).resumeStorageMock());
vi.mock("next/navigation", async () => (await import("./jobsHarness")).navigationMock());
vi.mock("@/lib/analytics/funnel", async () => (await import("./jobsHarness")).funnelMock());
vi.mock("@/lib/supabase/client", async () => {
  const fixture = (await import("./jobsHarness")).supabaseClientMock();
  return { createClient: () => ({ ...fixture.createClient(), from: (table: string) => {
    if (table !== "user_preferences") return fixture.createClient().from();
    return { select: policy.select, update: policy.update };
  } }) };
});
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
// Found by test id, not by heading text: the heading now names what the rail is doing ("Ranked by your saved
// preferences" when saved priorities are the only rows), so the old text lookup would fail for exactly the reader
// this file is about.
const panel = () => {
  const section = document.querySelector('[data-testid="current-filter-summary"]');
  if (!section) throw new Error("Current filters panel not found");
  return within(section as HTMLElement);
};

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  policy.ready = true;
  policy.select.mockReset();
  policy.update.mockReset();
  h.desktop = true;
  localStorage.clear();
  sessionStorage.clear();
  h.user = { id: "u1", email: "u1@example.com" };
  h.prefs = PREFS;
  h.transport = async () => page(JOBS, false, JOBS.length);
});
afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  window.history.replaceState(null, "", "/jobs");
});

describe("the panel heading says whether the rows filter or rank", () => {
  it("names the saved preferences as ranking when nothing is actually filtered", async () => {
    // Live walk, 21 Dec 2026: a Free reader saw "Current filters" over three saved values that only reorder the
    // Recommended feed, with an empty Active row above it.
    await mount("/jobs");
    expect(screen.getByText("Ranked by your saved preferences")).toBeTruthy();
    expect(screen.queryByText("Current filters")).toBeNull();
  });

  it("still says Current filters once the reader has applied one", async () => {
    await mount("/jobs?jobType=full-time");
    expect(screen.getByText("Current filters")).toBeTruthy();
    expect(screen.queryByText("Ranked by your saved preferences")).toBeNull();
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

  it("shows applied company types by name and only removes the clicked saved value", async () => {
    vi.stubEnv("NEXT_PUBLIC_ENFORCE_SAVED_FEED_CONSTRAINTS", "true");
    h.prefs = { preferredCompanyTypes: ["HIGH_PRODUCT_YC", "OTHER_STARTUPS"], excludedCompanyTypes: ["MNC_BIGTECH"] };
    const readScope = vi.fn(() => ({ single: async () => ({ data: { preferred_company_types: ["HIGH_PRODUCT_YC", "OTHER_STARTUPS", "FUTURE_TYPE"] }, error: null }) }));
    policy.select.mockReturnValue({ eq: readScope });
    const compare = vi.fn(() => ({ select: () => ({ single: async () => {
      h.prefs = { ...h.prefs, preferredCompanyTypes: ["OTHER_STARTUPS", "FUTURE_TYPE"] };
      return { data: { preferred_company_types: [...h.prefs.preferredCompanyTypes] }, error: null };
    } }) }));
    const writeScope = vi.fn(() => ({ eq: compare }));
    policy.update.mockReturnValue({ eq: writeScope });

    await mount("/jobs");
    const p = panel();
    expect(p.getByText("Product / YC")).toBeTruthy();
    expect(p.getByText("Startups")).toBeTruthy();
    expect(p.queryByText("HIGH_PRODUCT_YC")).toBeNull();
    expect(policy.update).not.toHaveBeenCalled();
    fireEvent.click(p.getByRole("button", { name: "Remove Product / YC from saved company types" }));
    await waitFor(() => expect(p.queryByText("Product / YC")).toBeNull());
    expect(p.getByText("Startups")).toBeTruthy();
    expect(policy.update).toHaveBeenCalledTimes(1);
    expect(policy.update).toHaveBeenCalledWith({ preferred_company_types: ["OTHER_STARTUPS", "FUTURE_TYPE"] });
    expect(readScope).toHaveBeenCalledWith("user_id", "u1");
    expect(writeScope).toHaveBeenCalledWith("user_id", "u1");
    expect(compare).toHaveBeenCalledWith("preferred_company_types", '{"HIGH_PRODUCT_YC","OTHER_STARTUPS","FUTURE_TYPE"}');
    expect(h.prefs.excludedCompanyTypes).toEqual(["MNC_BIGTECH"]);
  });

  it("does not claim a saved industry is applied when the server does not support it", async () => {
    vi.stubEnv("NEXT_PUBLIC_ENFORCE_SAVED_FEED_CONSTRAINTS", "true");
    policy.ready = false;
    h.prefs = { preferredIndustries: ["HIGH_PRODUCT_YC"] };
    await mount("/jobs");
    expect(panel().queryByText("Product / YC")).toBeNull();
  });

  // Owner, 13 Dec: with nothing applied the panel is silent. It used to print "No filters applied. Showing all
  // listings in this tab.", which is a claim the panel cannot make when the list is narrowed by entitlement.
  it("renders no rows and no claim when there is nothing saved and nothing explicit", async () => {
    h.prefs = {};
    await mount("/jobs");
    const p = panel();
    expect(p.queryByText(/No filters applied/)).toBeNull();
    expect(p.queryByText(/Showing all listings/)).toBeNull();
    expect(p.queryByText(/\(saved\)/)).toBeNull();
  });

  it("shows no saved rows and makes no claim for a signed-out visitor", async () => {
    h.user = null;
    await mount("/jobs");
    const p = panel();
    expect(p.queryByText(/No filters applied/)).toBeNull();
    expect(p.queryByText(/\(saved\)/)).toBeNull();
  });

  it("Clear all resets the session's filters and leaves the saved priorities listed", async () => {
    // Audit, 13 Dec: Clear all dropped the saved Country and Job type from the sidebar until a reload restored
    // them, while the drawer's copy promises "clearing one does not change your saved priorities".
    await mount("/jobs?category=design&remote=true&type=contract");
    const before = panel();
    expect(before.getByText("Country (saved)")).toBeTruthy();
    fireEvent.click(before.getByText("Clear all"));
    await act(async () => { await flush(); });
    const after = panel();
    expect(after.getByText("Country (saved)")).toBeTruthy();
    expect(after.getByText("Job type (saved)")).toBeTruthy();
    expect(h.calls.at(-1)).toMatchObject({ remoteOnly: false, jobType: "full-time", workModel: "" });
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

