// @vitest-environment jsdom
// Live walk, 23 Dec 2026 (Free reader, saved Country = IN, one search term, nothing matched): the empty state said
// "Try adjusting your search keyword or country filters". Country is Pro-locked for a Free reader, so the sentence
// sent them to a control that opens the paywall instead of the filter. The copy now names only what this reader can
// change here, and names a saved preference apart with where it does change.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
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

const PREFS = { countryCode: "IN", employmentTypes: ["full-time"], workModels: ["onsite"] };

async function mount(url: string) {
  window.history.replaceState(null, "", url);
  const view = render(<JobsPage />);
  await act(async () => { await flush(); });
  return view;
}

const advice = () => screen.getByText(/Try adjusting your|set in your saved preferences/);

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  h.desktop = true;
  localStorage.clear();
  sessionStorage.clear();
  h.user = { id: "u1", email: "u1@example.com" };
  h.isPro = false;
  h.prefs = PREFS;
  // Nothing matches: the empty state is what carries the advice.
  h.transport = async () => page([], false, 0);
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/jobs");
});

describe("the empty state's advice points only at controls this reader can open", () => {
  it("names the search keyword and puts the saved country in Settings", async () => {
    await mount("/jobs?search=zzqqxxv");
    // The keyword reaches the sentence through the debounced value, so wait for it rather than reading the first paint.
    await waitFor(
      () => expect(advice().textContent || "").toContain("Try adjusting your search keyword to view more opportunities."),
      { timeout: 4000 },
    );
    const text = advice().textContent || "";
    expect(text).toContain("Your country filter is set in your saved preferences; change it in Settings.");
    // The defect itself: a country "filter" named as if it were a control on this page.
    expect(text).not.toMatch(/country filters/);
  });

});
