// @vitest-environment jsdom
// Owner report, 13 Dec: with `excludedSkills=["Python"]` on every feed request, the Current filters panel still said
// "No filters applied. Showing all listings in this tab." - a false statement about the reader's own feed. The filter
// was applied and invisible, and the only way back was to reopen the drawer and find the chip inside it.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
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

const prefsWith = (excludedSkills: string[]) => ({
  roles: [],
  categories: [],
  employmentTypes: [],
  locations: [],
  remotePreference: "any",
  onboardingCompleted: true,
  eligibilityFilter: true,
  excludedSkills,
  updatedAt: "2026-12-13T00:00:00.000Z",
});

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  saved.length = 0;
  localStorage.clear();
  window.history.replaceState(null, "", "/jobs");
  h.user = { id: "fx-pro", email: "pro@example.invalid" };
  h.isPro = true;
  h.transport = async () => page([fixtureJob(1)], false, 1);
});
afterEach(() => {
  cleanup();
});

describe("the Current filters panel tells the truth about the excluded skills", () => {
  it("names the excluded skills while they are applied to the feed", async () => {
    h.prefs = prefsWith(["Python"]);
    render(<JobsPage />);
    await flush();

    const panel = await screen.findByTestId("current-filter-summary");
    await waitFor(() => expect(panel.textContent).toContain("Excluded skills"));
    expect(panel.textContent).toContain("Python");
    // And it no longer claims nothing is applied.
    expect(panel.textContent).not.toContain("No filters applied");
  });

  it("lets the reader take the exclusion off from the panel itself", async () => {
    h.prefs = prefsWith(["Python"]);
    render(<JobsPage />);
    await flush();
    await screen.findByTestId("current-filter-summary");

    const remove = await screen.findByRole("button", { name: /remove the excluded skills filter/i });
    fireEvent.click(remove);
    await flush();

    expect(saved).toHaveLength(1);
    expect(saved[0].prefs.excludedSkills).toEqual([]);
    // Every other saved preference survives the removal: this clears one filter, not the profile.
    expect(saved[0].prefs.onboardingCompleted).toBe(true);
    expect(saved[0].userId).toBe("fx-pro");
    await waitFor(() => expect(screen.getByTestId("current-filter-summary").textContent).not.toContain("Python"));
  });

  it("shows no such row when nothing is excluded", async () => {
    h.prefs = prefsWith([]);
    render(<JobsPage />);
    await flush();

    const panel = await screen.findByTestId("current-filter-summary");
    expect(panel.textContent).not.toContain("Excluded skills");
  });
});
