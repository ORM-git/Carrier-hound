// @vitest-environment jsdom
// Owner, 14 Dec: the phone's category rows must reach the same `?category=` filter the All Filters drawer writes.
// Before this, picking a titleless category saved a preference that only re-ranked the feed, so the reader saw the
// same jobs in a different order and had no way to remove the filter. One mechanism, not two.
//
// Owner, 15 Dec: the pick is the phone filter sheet's own row now (PhoneVideoFilters), not the preferences sheet's
// list. The row opens a second stage of the same dialog - a picker named for the field it picks - the pick lands in
// the sheet's draft, and Update is what applies it to the page. So the harness carries a category catalog: the sheet
// reads useCategoryCatalog for its options, and without one the picker is empty and the pick cannot be expressed.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { fixtureJob, flush, h, installBrowserStandIns, page, resetHarness } from "./jobsHarness";

const saved = vi.hoisted(() => [] as Array<{ prefs: any; userId: string }>);

// The category list at the hook boundary. The list is the data's, not this page's - the real hook reads it from
// GET /api/jobs/categories - so it is stubbed to the two categories this file picks between. Shape is the hook's own
// contract: options/loading/degraded/approximate.
const catalog = vi.hoisted(() => ({
  options: [
    { id: "retail", label: "Retail", count: 12 },
    { id: "engineering", label: "Engineering", count: 40 },
  ],
  loading: false,
  degraded: false,
  approximate: false,
}));

vi.mock("@/lib/jobs/service", async () => (await import("./jobsHarness")).jobsServiceMock());
vi.mock("@/lib/auth/session", async () => {
  const base = await (await import("./jobsHarness")).sessionMock();
  return {
    ...base,
    saveUserPreferences: async (prefs: any, userId: string) => {
      saved.push({ prefs, userId });
    },
  };
});
vi.mock("@/lib/billing/subscription", async () => (await import("./jobsHarness")).billingMock());
vi.mock("@/lib/tracker/storage", async () => (await import("./jobsHarness")).trackerMock());
vi.mock("@/lib/resume/storage", async () => (await import("./jobsHarness")).resumeStorageMock());
vi.mock("next/navigation", async () => (await import("./jobsHarness")).navigationMock());
vi.mock("@/lib/analytics/funnel", async () => (await import("./jobsHarness")).funnelMock());
vi.mock("@/lib/supabase/client", async () => (await import("./jobsHarness")).supabaseClientMock());
vi.mock("react-toastify", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn() }) }));
vi.mock("@/components/jobs/useCategoryCatalog", () => ({ useCategoryCatalog: () => catalog }));

import JobsPage from "@/app/jobs/page";

const basePrefs = {
  roles: [] as string[],
  categories: [] as string[],
  employmentTypes: [] as string[],
  locations: [] as string[],
  remotePreference: "any",
  onboardingCompleted: true,
  eligibilityFilter: true,
  excludedSkills: [] as string[],
  updatedAt: "2026-12-14T00:00:00.000Z",
};

// The page writes its filters to the URL through router.replace; the harness router is wired to do the same here, so
// these assertions read the page's real URL rather than the last call it happened to make.
const lastUrl = () => window.location.pathname + window.location.search;

const openFilterSheet = async () => {
  fireEvent.click(screen.getByRole("button", { name: "Open filter settings" }));
  await flush(4);
};

// The sheet's category row. Its group header names the section it heads, and the row that opens the option list is
// the one inside that section - the sheet draws one "Add" per pickable field, so the section is what says which.
const categoryRow = () => {
  const dialog = within(screen.getByRole("dialog", { name: "Filter positions" }));
  const section = dialog.getByRole("button", { name: /^Job category/ }).closest("section");
  if (!section) throw new Error("the sheet's Job category group is not on screen");
  return within(section);
};

// Row -> picker. The picker is the second stage of the same dialog, named for the field being picked.
const openCategoryPicker = async () => {
  fireEvent.click(categoryRow().getByRole("button", { name: /^(Add|Change)$/ }));
  await flush(2);
  return within(screen.getByRole("dialog", { name: "Job category" }));
};

// Pick an option, then come back to the sheet without applying: the sheet's Update is what commits the draft.
const pickCategory = async (label: string) => {
  const picker = await openCategoryPicker();
  fireEvent.click(picker.getByRole("button", { name: label }));
  await flush();
  // The pick registered on the option itself before anything is applied.
  expect(picker.getByRole("button", { name: label }).getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(screen.getByRole("button", { name: "Back to filters" }));
  await flush();
};

const applySheet = async () => {
  fireEvent.click(screen.getByRole("button", { name: "Update" }));
  await flush(4);
};

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  saved.length = 0;
  localStorage.clear();
  window.history.replaceState(null, "", "/jobs");
  h.router.replace.mockImplementation((u: string) => window.history.replaceState(null, "", u));
  h.desktop = false; // 390px phone
  h.user = { id: "fx-pro", email: "pro@example.invalid" };
  h.isPro = true;
  h.prefs = { ...basePrefs };
  h.transport = async () => page([fixtureJob(1), fixtureJob(2)], false, 2);
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/jobs");
});

describe("a phone category pick applies the page's category filter", () => {
  it("writes ?category=, counts as one active filter, and sends the category on the feed request", async () => {
    render(<JobsPage />);
    await flush();
    await openFilterSheet();

    // Before the pick: no category filter in the URL, nothing counted, and the row is empty.
    expect(lastUrl()).not.toContain("category=");
    expect(screen.getByRole("button", { name: "Job category filter: All" })).toBeTruthy();
    expect(categoryRow().getByRole("button", { name: "Add" })).toBeTruthy();

    await pickCategory("Retail");
    // The row behind the picker carries the pick, and nothing has been applied yet.
    expect(categoryRow().getByText("Retail")).toBeTruthy();
    expect(lastUrl()).not.toContain("category=");

    await applySheet();

    // 1. The URL param - the same one the All Filters drawer writes.
    await waitFor(() => expect(lastUrl()).toContain("category=retail"));
    // 2. The filter bar's category control shows the pick, the same chip the All Filters drawer sets - named by the
    // label a reader sees ("Retail"), not the stored slug, which is what the control now reads (18 Dec).
    await waitFor(() => expect(screen.getByRole("button", { name: "Job category filter: Retail" })).toBeTruthy());
    // 3. The feed request is a hard category filter, not a re-rank.
    await waitFor(() => expect(h.calls.at(-1)?.category).toBe("retail"));
    // 4. Nothing was written to the saved preferences: the row is a filter now, not a stored preference.
    expect(saved).toHaveLength(0);
    expect(h.prefs.categories).toEqual([]);
    // 5. One applied filter, counted once. Two surfaces say so on the phone: the sheet's own header count, and the
    // Filters badge staying clear - for a signed-in reader that badge counts saved preferences, and this pick is a
    // filter, not a saved preference (the All Filters drawer's own count is activeFilterGroupCount, covered by
    // src/lib/jobs/__tests__/activeFilterCount.test.ts).
    await openFilterSheet();
    expect(screen.getByLabelText("1 selected filters")).toBeTruthy();
    const trigger = within(screen.getByRole("button", { name: "Open filter settings" }));
    expect(trigger.queryByText(/^\d+$/)).toBeNull();
  });

  it("lets a Free phone reader apply and clear the final category without changing saved preferences", async () => {
    h.user = { id: "fx-free", email: "free@example.invalid" };
    h.isPro = false;
    const savedCategories = ["engineering"];
    h.prefs = { ...basePrefs, categories: savedCategories };
    const originalPrefs = structuredClone(h.prefs);
    const categoryParam = () => new URLSearchParams(window.location.search).get("category");

    render(<JobsPage />);
    await flush();
    await openFilterSheet();
    const drawer = () => within(screen.getByRole("dialog", { name: "Filter positions" }));
    expect(drawer().getByRole("button", { name: "Job type: Pro feature" })).toBeTruthy();
    expect((drawer().getByRole("button", { name: "Update" }) as HTMLButtonElement).disabled).toBe(true);
    await pickCategory("Retail");
    await applySheet();
    await waitFor(() => expect(categoryParam()).toBe("retail"));
    await waitFor(() => expect(h.calls.at(-1)?.category).toBe("retail"));

    await openFilterSheet();
    fireEvent.click(drawer().getByRole("button", { name: "Remove filter Retail" }));
    expect(screen.getByLabelText("0 selected filters")).toBeTruthy();
    expect(categoryParam()).toBe("retail");
    const requestsBeforeClear = h.calls.length;
    await applySheet();

    await waitFor(() => expect(categoryParam()).toBeNull());
    await waitFor(() => expect(h.calls.length).toBeGreaterThan(requestsBeforeClear));
    expect(h.calls[requestsBeforeClear]?.category ?? "").toBe("");
    expect(saved).toHaveLength(0);
    expect(h.prefs).toEqual(originalPrefs);
  });

  it("reopens the sheet with the applied row checked, and clearing the row removes the filter", async () => {
    window.history.replaceState(null, "", "/jobs?category=retail");
    render(<JobsPage />);
    await flush();
    await openFilterSheet();

    // The row shows what is applied - the category's label, not an empty "Add".
    expect(categoryRow().getByText("Retail")).toBeTruthy();
    expect(categoryRow().getByRole("button", { name: "Change" })).toBeTruthy();
    // and the option list opens with Retail as the selected option.
    const picker = await openCategoryPicker();
    expect(picker.getByRole("button", { name: "Retail" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Back to filters" }));
    await flush();

    // Clearing the same row. The picker is single-select, so the row's own remove control is how a category comes
    // off; Update is still what drops it from the page.
    fireEvent.click(categoryRow().getByRole("button", { name: "Remove Job category" }));
    await flush();
    expect(categoryRow().queryByText("Retail")).toBeNull();
    await applySheet();

    await waitFor(() => expect(lastUrl().startsWith("/jobs")).toBe(true));
    await waitFor(() => expect(lastUrl()).not.toContain("category="));
    await waitFor(() => expect(h.calls.at(-1)?.category ?? "").toBe(""));
  });
});

// Row 90. The city picker wrote the draft the moment a value was chosen, and then its only forward-labelled control
// went disabled - it read the query, and choosing clears the query - while the way back was the header X labelled
// "Back to filters". A reader was asked to confirm with a dead button and to go back with something that read like a
// cancel. The confirm now uses what is actually chosen and returns to the filters with it applied.
describe("the phone city picker confirms with an enabled control (row 90)", () => {
  const cityField = () => {
    const dialog = within(screen.getByRole("dialog", { name: "Filter positions" }));
    const section = dialog.getByRole("button", { name: /^Basic Job Criteria/ }).closest("section");
    if (!section) throw new Error("the sheet's Basic Job Criteria group is not on screen");
    const label = within(section).getByText("City or specific area");
    const field = label.parentElement;
    if (!field) throw new Error("the city field is not on screen");
    return within(field);
  };

  const openCityPicker = async () => {
    fireEvent.click(cityField().getByRole("button", { name: /^(Add|Change)$/ }));
    await flush(2);
    return within(screen.getByRole("dialog", { name: "City or specific area" }));
  };

  it("returns to the filters with the typed city applied, and never leaves the forward control disabled", async () => {
    render(<JobsPage />);
    await flush();
    await openFilterSheet();

    const picker = await openCityPicker();
    // Nothing typed and nothing chosen: there is nothing to confirm yet.
    expect((picker.getByRole("button", { name: "Use selection" }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.change(picker.getByRole("searchbox", { name: "Search City or specific area" }), { target: { value: "Mumbai" } });
    await flush();
    const use = picker.getByRole("button", { name: "Use Mumbai" }) as HTMLButtonElement;
    expect(use.disabled).toBe(false);
    fireEvent.click(use);
    await flush();

    // Back on the panel with the value on the field, without the reader having to find a control labelled "Back".
    expect(screen.getByRole("dialog", { name: "Filter positions" })).toBeTruthy();
    expect(cityField().getByText("Mumbai")).toBeTruthy();
    expect(cityField().getByRole("button", { name: "Change" })).toBeTruthy();

    // Reopening: the value is chosen, so the confirm is enabled and names it. This is the cell that reds if the
    // button goes back to reading only the query.
    const reopened = await openCityPicker();
    const confirm = reopened.getByRole("button", { name: "Use Mumbai" }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(false);
    fireEvent.click(confirm);
    await flush();
    expect(screen.getByRole("dialog", { name: "Filter positions" })).toBeTruthy();
    expect(cityField().getByText("Mumbai")).toBeTruthy();
  });
});
