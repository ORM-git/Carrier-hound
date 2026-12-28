// @vitest-environment jsdom
// The two filter writes the jobs page performs from its own bar, at the PAGE level.
//
// Row 205 (PR #2967): tapping "Any time" on the Date posted bar clears the window saved in the reader's preferences.
// Row 203 (PR #2966, plus #2980 for the INR case): a salary floor set on this screen is saved, so a reload remembers it.
//
// Both features are live and each has a module test (dateWindowSave, salaryFloorSave) that stays GREEN if the page's
// call site is deleted: those suites test the patch builder, not that the page ever calls it. These cells are the ones
// that fail when the wiring goes, which is the only thing that can regress in a refactor of handleFilterChange.
//
// The second assertion in each cell is not decoration: `saveUserPreferences` is a full-row upsert, so a save carrying
// only the changed field would erase the reader's roles, locations, categories, job types and work auth.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { fixtureJob, flush, h, installBrowserStandIns, page, resetHarness } from "./jobsHarness";

const saved = vi.hoisted(() => [] as Array<{ prefs: any; userId: string }>);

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

import JobsPage from "@/app/jobs/page";

// An INR reader with a saved 24h window and an 8L floor. Every field is here for a reason: `datePosted` is what row
// 205 clears, `minSalary`/`salaryCurrency` are what row 203 changes (and what makes the floor an INR ladder), and the
// rest are the preferences a one-field save would erase.
const PREFS = {
  roles: ["Backend Engineer"],
  categories: ["engineering"],
  employmentTypes: ["full-time"],
  locations: ["India"],
  remotePreference: "any",
  experienceLevel: "senior",
  minSalary: 800000,
  salaryCurrency: "INR",
  datePosted: "24h",
  onboardingCompleted: true,
  updatedAt: "2026-12-20T00:00:00.000Z",
};

/**
 * Mount the page with the saved row loaded.
 *
 * The page's write path is guarded on `user && preferences`, and the preferences read lands a few ticks after the
 * first paint, so a click fired straight after `flush()` can beat it and no save happens at all - a green-looking
 * assertion on `saved` that never proves anything. The wait below is the page's own proof that the row arrived: the
 * Min Salary control seeds from `preferences.minSalary` (salaryFloorSeed, 19 Dec), so a chip that no longer reads
 * "All" is a chip drawn from the loaded row.
 */
async function mountWithSavedPrefs(prefs: typeof PREFS = PREFS) {
  h.prefs = { ...prefs };
  render(<JobsPage />);
  await flush();
  const salaryChip = screen.getByRole("button", { name: /^Min Salary filter:/ });
  await waitFor(() => expect(salaryChip.getAttribute("aria-label")).not.toBe("Min Salary filter: All"));
}

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  saved.length = 0;
  localStorage.clear();
  sessionStorage.clear();
  window.history.replaceState(null, "", "/jobs");
  h.user = { id: "fx-pro", email: "pro@example.invalid" };
  // Paid, definitive and desktop: the bar's chips are the Pro ones (a Free reader gets the lock buttons instead),
  // and the desktop bar is where these two controls live.
  h.isPro = true;
  h.proDefinitive = true;
  h.desktop = true;
  h.transport = async () => page([fixtureJob(1)], false, 1);
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/jobs");
});

describe("the jobs bar writes what it says it writes", () => {
  // Row 205. Tapping "Any time" is the only way to undo a saved window from this screen - and it has to clear the
  // STORED window, not just the chip, because the feed applies the stored one server-side.
  //
  // This cell runs with NEXT_PUBLIC_ENFORCE_SAVED_FEED_CONSTRAINTS unset, so the saved 24h is not applied to this
  // request and the control reads "Any time" - which is the value the reader must be able to find here. The same
  // removal on the enforced side, where the control now reads "Past 3 days", is proved in savedDateWindowRow.test.tsx
  // (row 205's control half); before that card this cell was the only cover, and it covered the non-enforced path.
  it("clearing the Date posted bar saves the cleared window with the whole row (row 205)", async () => {
    await mountWithSavedPrefs();
    expect(screen.getByRole("button", { name: "Date posted filter: Any time" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Date posted filter: Any time" }));
    const dialog = screen.getByRole("dialog", { name: "Filter by Date Posted" });
    fireEvent.click(within(dialog).getByLabelText("Any time"));
    fireEvent.click(within(dialog).getByRole("button", { name: "Confirm" }));

    await waitFor(() => expect(saved).toHaveLength(1));
    expect(saved[0].userId).toBe("fx-pro");
    expect(saved[0].prefs.datePosted).toBeNull();
    // The full-row upsert carries the loaded row, not only the cleared field.
    expect(saved[0].prefs.roles).toEqual(["Backend Engineer"]);
    expect(saved[0].prefs.categories).toEqual(["engineering"]);
    expect(saved[0].prefs.employmentTypes).toEqual(["full-time"]);
    expect(saved[0].prefs.locations).toEqual(["India"]);
    expect(saved[0].prefs.experienceLevel).toBe("senior");
    expect(saved[0].prefs.minSalary).toBe(800000);
    expect(saved[0].prefs.salaryCurrency).toBe("INR");
    expect(saved[0].prefs.onboardingCompleted).toBe(true);
  });

  // Row 203. The floor control fires per keystroke/slide, so the write is debounced through salaryFloorSave; the cell
  // waits for it rather than asserting synchronously. 12L INR is the case #2980 fixed (a lakh-currency floor was read
  // as dollars), so the saved row must carry both the number and the currency it was entered in.
  it("a salary floor set on the jobs screen is saved with the whole row (row 203)", async () => {
    await mountWithSavedPrefs();

    fireEvent.click(screen.getByRole("button", { name: /^Min Salary filter:/ }));
    const dialog = screen.getByRole("dialog", { name: "Filter by Minimum Salary" });
    fireEvent.change(within(dialog).getByLabelText("Minimum annual salary"), { target: { value: "1200000" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Confirm" }));

    await waitFor(() => expect(saved).toHaveLength(1), { timeout: 3000 });
    expect(saved[0].userId).toBe("fx-pro");
    expect(saved[0].prefs.minSalary).toBe(1200000);
    expect(saved[0].prefs.salaryCurrency).toBe("INR");
    // Same full-row rule: the floor is not allowed to take the reader's profile with it.
    expect(saved[0].prefs.roles).toEqual(["Backend Engineer"]);
    expect(saved[0].prefs.categories).toEqual(["engineering"]);
    expect(saved[0].prefs.employmentTypes).toEqual(["full-time"]);
    expect(saved[0].prefs.locations).toEqual(["India"]);
    expect(saved[0].prefs.experienceLevel).toBe("senior");
    expect(saved[0].prefs.datePosted).toBe("24h");
    expect(saved[0].prefs.onboardingCompleted).toBe(true);
  });
});
