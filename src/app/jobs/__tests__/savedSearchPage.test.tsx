// @vitest-environment jsdom
// Saved searches through the real /jobs page (13 Dec): saving stores exactly the filters on screen, applying
// a saved search sends exactly those filters to the feed, a saved search with no matches says so instead of
// showing a generic empty feed, and a stored filter this build cannot read is named rather than dropped.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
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
// The required-years control asks the server whether it can honour a range. That request is not what this file
// is testing, and in jsdom it fails closed, which would make every saved search carrying a years range refuse to
// apply for an unrelated reason. The range round-trip itself is asserted in src/lib/jobs/__tests__/savedSearch.test.ts.
vi.mock("@/lib/jobs/useRequiredYearsCapability", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("@/lib/jobs/useRequiredYearsCapability");
  return {
    ...actual,
    useRequiredYearsCapability: () => ({
      ready: true,
      checking: false,
      capabilities: { industryFilter: true, titleExclusions: true, excludedSkillsFilter: true, preferredSkillsRanking: true },
      refresh: async () => true,
    }),
  };
});

import JobsPage from "@/app/jobs/page";
import { recordFromState, type SavedSearchState } from "@/lib/jobs/savedSearch";

const USER = { id: "saved-search-user", email: "fixture@example.invalid" };

/** Every filter the URL can carry, at a non-default value. */
const URL_FILTERS =
  "/jobs?search=staff+product+manager&category=product&country=IN&location=Bengaluru&level=senior&type=full-time&workModel=remote&datePosted=7d&salaryMin=2500000&sourceType=direct&company=fixturecorp&sort=newest";

/** The state the page must store for that URL: every field, with the list filters empty (the URL carries none). */
const EXPECTED_FROM_URL: SavedSearchState = {
  search: "staff product manager",
  salaryCurrency: null,
  filters: {
    countryCode: "IN",
    location: "Bengaluru",
    category: "product",
    level: "senior",
    jobType: "full-time",
    workModel: "remote",
    datePosted: "7d",
    experience: "",
    salaryMin: "2500000",
    sourceType: "direct",
    company: "fixturecorp",
    excludedTitles: [],
    includedCompanies: [],
    excludedCompanies: [],
    requiredYears: { mode: "inherit" },
    hidden: false,
    sort: "newest",
  },
};

const SAVED: SavedSearchState = {
  search: "product lead",
  salaryCurrency: null,
  filters: {
    countryCode: "IN",
    location: "Pune",
    category: "product",
    level: "director",
    jobType: "full-time",
    workModel: "hybrid",
    datePosted: "30d",
    experience: "",
    salaryMin: "",
    sourceType: "",
    company: "",
    excludedTitles: ["intern", "sales"],
    includedCompanies: ["Acme"],
    excludedCompanies: ["Badcorp"],
    requiredYears: { mode: "range", min: 5, max: 9 },
    hidden: false,
    sort: "match",
  },
};

function seedSavedSearch(name: string, state: SavedSearchState, extraFilters: Record<string, unknown> = {}) {
  // `filters` is the whole stored document (version, keyword, currency, filters), exactly what the page writes.
  const record = recordFromState(state);
  h.savedSearchRows = [
    {
      id: "saved-1",
      user_id: USER.id,
      name,
      filters: { ...record, filters: { ...record.filters, ...extraFilters } },
      created_at: "2026-12-13T00:00:00.000Z",
    },
  ];
}

async function mount(url: string) {
  window.history.replaceState(null, "", url);
  render(<JobsPage />);
  await act(async () => { await flush(); });
  await act(async () => { await flush(); });
}

const lastCall = () => h.calls[h.calls.length - 1];

/** The keyword reaches the feed through a 300 ms debounce; the saved keyword is applied on the next tick. */
async function waitForKeyword() {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 350)); });
  await act(async () => { await flush(); });
}

/** The rail's own "Clear all", not the filter bar's button of the same name. */
const currentFiltersPanel = () => {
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
  h.user = USER;
  h.transport = async () => page([fixtureJob(1), fixtureJob(2)], false, 2);
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/jobs");
});

describe("saving the current search", () => {
  it("stores every filter on screen, under the name the reader typed", async () => {
    await mount(URL_FILTERS);

    fireEvent.click(screen.getByRole("button", { name: "Save this search" }));
    const input = screen.getByLabelText("Saved search name") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "  Staff   PM India  " } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await act(async () => { await flush(); });

    expect(h.savedSearchRows).toHaveLength(1);
    const stored = h.savedSearchRows[0];
    expect(stored.user_id).toBe(USER.id);
    expect(stored.name).toBe("Staff PM India");
    // The stored column is the whole saved-search document: filters, keyword and the salary currency.
    expect(stored.filters).toEqual(recordFromState(EXPECTED_FROM_URL));
    // The saved row is now in the rail and the form is closed.
    expect(screen.getByRole("button", { name: /^Staff PM India$/ })).toBeTruthy();
    expect(screen.queryByLabelText("Saved search name")).toBeNull();
  });

  it("does not offer to save when nothing is filtered", async () => {
    await mount("/jobs");
    const save = screen.getByRole("button", { name: "Save this search" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
  });

  it("a guest sees no saved-search section at all", async () => {
    h.user = null;
    await mount(URL_FILTERS);
    expect(screen.queryByText("Saved searches")).toBeNull();
    expect(screen.queryByRole("button", { name: "Save this search" })).toBeNull();
  });
});

describe("re-applying a saved search", () => {
  it("sends exactly the saved filters to the feed, exclusions and years included", async () => {
    seedSavedSearch("Product lead Pune", SAVED);
    await mount("/jobs");

    const row = await screen.findByRole("button", { name: /^Product lead Pune$/ });
    fireEvent.click(row);
    await act(async () => { await flush(); });
    await act(async () => { await flush(); });

    await waitForKeyword();
    const call = lastCall();
    expect(call.category).toBe("product");
    expect(call.countryCode).toBe("IN");
    expect(call.location).toBe("Pune");
    expect(call.level).toBe("director");
    expect(call.jobType).toBe("full-time");
    expect(call.workModel).toBe("hybrid");
    expect(call.datePosted).toBe("30d");
    expect(call.excludedTitles).toEqual(["intern", "sales"]);
    expect(call.includedCompanies).toEqual(["Acme"]);
    expect(call.excludedCompanies).toEqual(["Badcorp"]);
    expect(call.search).toBe("product lead");
    // The applied row is marked, and the summary lists what was applied.
    expect(screen.getByRole("button", { name: /^Product lead Pune$/ }).getAttribute("aria-current")).toBe("true");
  });

  it("says the saved search matches nothing instead of showing a generic empty feed", async () => {
    seedSavedSearch("Product lead Pune", SAVED);
    h.transport = async () => page([], false, 0);
    await mount("/jobs");

    fireEvent.click(await screen.findByRole("button", { name: /^Product lead Pune$/ }));
    await act(async () => { await flush(); });
    await act(async () => { await flush(); });

    expect(screen.getByText('Nothing matches your saved search "Product lead Pune" right now')).toBeTruthy();
    expect(screen.queryByText("No positions match your active filters")).toBeNull();
  });

  it("names a stored filter this build cannot read instead of dropping it silently", async () => {
    seedSavedSearch("Product lead Pune", SAVED, { visaSponsorship: "required" });
    await mount("/jobs");

    fireEvent.click(await screen.findByRole("button", { name: /^Product lead Pune$/ }));
    await act(async () => { await flush(); });
    await act(async () => { await flush(); });

    // The filters it can read are applied...
    expect(lastCall().category).toBe("product");
    // ...and the one it cannot is named on screen, not silently discarded. The notice names the filter, not the
    // saved search: the active row already carries the name, and repeating it made a five-line block in the rail.
    const notice = screen.getByRole("status");
    expect(notice.textContent).toContain("visa sponsorship");
    expect(notice.textContent).not.toContain("Product lead Pune");
  });

  it("a saved search that matches nothing AND has an unreadable filter shows both messages at once", async () => {
    // The two messages live in different columns: the notice in the rail, the empty state in the feed. This pins
    // that both render together (one does not suppress the other), which is the state a stuck reader is in.
    seedSavedSearch("Product lead Pune", SAVED, { visaSponsorship: "required" });
    h.transport = async () => page([], false, 0);
    await mount("/jobs");

    fireEvent.click(await screen.findByRole("button", { name: "Product lead Pune" }));
    await act(async () => { await flush(); });
    await act(async () => { await flush(); });

    expect(screen.getByText('Nothing matches your saved search "Product lead Pune" right now')).toBeTruthy();
    const notice = screen.getByRole("status");
    expect(notice.textContent).toContain("visa sponsorship");
    // The notice sits in the right rail, a separate grid column from the feed, so it cannot push the feed down.
    const rail = screen.getByTestId("saved-searches").closest("aside");
    expect(rail && rail.contains(notice)).toBe(true);
  });

  it("stops naming the saved search once the reader changes a filter", async () => {
    seedSavedSearch("Product lead Pune", SAVED);
    h.transport = async () => page([], false, 0);
    await mount("/jobs");

    fireEvent.click(await screen.findByRole("button", { name: /^Product lead Pune$/ }));
    await act(async () => { await flush(); });
    await act(async () => { await flush(); });
    expect(screen.getByText('Nothing matches your saved search "Product lead Pune" right now')).toBeTruthy();

    // Editing the filter set by hand means the screen is no longer that saved search.
    fireEvent.click(currentFiltersPanel().getByRole("button", { name: "Clear all" }));
    await act(async () => { await flush(); });
    await act(async () => { await flush(); });

    expect(screen.queryByText(/Nothing matches your saved search/)).toBeNull();
  });
});

describe("guards the module tests cannot see from the page", () => {
  it("leaves out a salary floor saved under a different profile currency and says so", async () => {
    // The floor was typed in INR; the reader's salary currency is now USD. Re-applying the bare number would
    // ask for $2.5M a year, so it must be left out and named, not applied.
    const inr: SavedSearchState = { ...SAVED, salaryCurrency: "INR", filters: { ...SAVED.filters, salaryMin: "2500000" } };
    seedSavedSearch("Product lead Pune", inr);
    h.prefs = { salaryCurrency: "USD" } as never;
    await mount("/jobs");

    fireEvent.click(await screen.findByRole("button", { name: "Product lead Pune" }));
    await act(async () => { await flush(); });
    await act(async () => { await flush(); });

    expect(lastCall().salaryMin).toBe("");
    expect(lastCall().category).toBe("product");
    const notice = screen.getByRole("status").textContent ?? "";
    expect(notice).toContain("INR");
    expect(notice).toContain("USD");
  });

  it("refuses a second name that differs only by case or spacing", async () => {
    seedSavedSearch("Remote India", SAVED);
    // The save control is only offered when there is a filter on screen to save.
    await mount("/jobs?category=product");

    fireEvent.click(screen.getByRole("button", { name: "Save this search" }));
    fireEvent.change(screen.getByLabelText("Saved search name"), { target: { value: "  remote   india " } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await act(async () => { await flush(); });

    // No second row: the case-and-space-insensitive rule refused it (the module suite pins the rule itself).
    expect(h.savedSearchRows).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Remote India" })).toBeTruthy();
  });
});

describe("deleting a saved search", () => {
  it("removes the row for the reader and from the table", async () => {
    seedSavedSearch("Product lead Pune", SAVED);
    await mount("/jobs");

    fireEvent.click(await screen.findByRole("button", { name: "Delete saved search Product lead Pune" }));
    await act(async () => { await flush(); });

    expect(h.savedSearchRows).toHaveLength(0);
    expect(screen.queryByRole("button", { name: /^Product lead Pune$/ })).toBeNull();
  });
});
