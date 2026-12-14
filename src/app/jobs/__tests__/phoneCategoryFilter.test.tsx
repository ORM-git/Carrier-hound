// @vitest-environment jsdom
// Owner, 14 Dec: the phone's category rows must reach the same `?category=` filter the All Filters drawer writes.
// Before this, picking a titleless category saved a preference that only re-ranked the feed, so the reader saw the
// same jobs in a different order and had no way to remove the filter. One mechanism, not two.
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

const openSheet = async () => {
  fireEvent.click(screen.getByRole("button", { name: "Open filter settings" }));
  await flush(3);
};

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  saved.length = 0;
  localStorage.clear();
  window.history.replaceState(null, "", "/jobs");
  h.desktop = false; // 390px phone
  h.user = { id: "fx-pro", email: "pro@example.invalid" };
  h.isPro = true;
  h.prefs = { ...basePrefs };
  h.transport = async () => page([fixtureJob(1), fixtureJob(2)], false, 2);
});
afterEach(() => {
  cleanup();
});

describe("a phone category pick applies the page's category filter", () => {
  it("writes ?category=, counts as one active filter, and sends the category on the feed request", async () => {
    render(<JobsPage />);
    await flush();
    await openSheet();

    // Before the pick: no category filter, nothing counted on the trigger.
    expect(h.router.replace.mock.calls.some(([u]) => String(u).includes("category="))).toBe(false);
    expect(screen.getByRole("button", { name: "Job category filter: All" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /Choose job functions|Add job function/ }));
    await flush(2);
    const rows = within(screen.getByRole("group", { name: "Categories" }));
    fireEvent.click(rows.getByRole("checkbox", { name: "Retail" }));
    await flush();

    // 1. The URL param - the same one the All Filters drawer writes (the page writes it through router.replace).
    await waitFor(() => expect(h.router.replace.mock.calls.some(([u]) => String(u).includes("category=retail"))).toBe(true));
    // 2. The filter bar's category control shows the pick, the same chip the All Filters drawer sets.
    await waitFor(() => expect(screen.getByRole("button", { name: "Job category filter: retail" })).toBeTruthy());
    // 3. The feed request is a hard category filter, not a re-rank.
    await waitFor(() => expect(h.calls.at(-1)?.category).toBe("retail"));
    // 4. Nothing was written to the saved preferences: the row is a filter now, not a stored preference.
    expect(saved).toHaveLength(0);
    expect(h.prefs.categories).toEqual([]);
  });

  it("reopens the sheet with the applied row checked, and picking it again clears the filter", async () => {
    window.history.replaceState(null, "", "/jobs?category=retail");
    render(<JobsPage />);
    await flush();
    await openSheet();
    fireEvent.click(screen.getByRole("button", { name: /Choose job functions|Add job function/ }));
    await flush(2);
    const rows = within(screen.getByRole("group", { name: "Categories" }));
    expect((rows.getByRole("checkbox", { name: "Retail" }) as HTMLInputElement).checked).toBe(true);

    const before = h.router.replace.mock.calls.length;
    fireEvent.click(rows.getByRole("checkbox", { name: "Retail" }));
    await flush();
    await waitFor(() =>
      expect(
        h.router.replace.mock.calls.slice(before).some(([u]) => String(u).startsWith("/jobs") && !String(u).includes("category="))
      ).toBe(true)
    );
    await waitFor(() => expect(h.calls.at(-1)?.category ?? "").toBe(""));
  });
});
