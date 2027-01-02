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
    // The layout is an input to this DOM, so pin it and prove the pin: the page reads `(max-width: 639px)` through
    // matchMedia, which answers from `h.desktop` (jobsHarness). If that ever drifts, this line says so instead of the
    // cell failing later on copy that a different layout does not render.
    window.innerWidth = 1280;
    expect(window.matchMedia("(max-width: 639px)").matches).toBe(false);
    await mount("/jobs?search=zzqqxxv");
    // Row 364: the keyword becomes part of the page 300 ms of real time after the mount, in a transition, and the sentence
    // is drawn only after the answer to that second request. In a shard, with coverage on and another worker beside it, the
    // mount and that wait together can pass vitest's 5 seconds for a cell. So wait for the request first: if the keyword
    // never arrives, this line says so, and the copy below is then read on a page that has it.
    await waitFor(() => expect(h.calls.some((call) => call.search === "zzqqxxv")).toBe(true), { timeout: 15000 });
    // ONE read, one assertion window. The keyword reaches the sentence through the debounced value, and a late context
    // read re-enters the loading state, so reading the advice inside waitFor and again afterwards sampled two different
    // renders - that is what failed on CI under coverage and passed standalone. Every assertion below is made on the
    // same text, and the copy is not asserted anywhere outside this single waitFor.
    await waitFor(
      () => {
        const text = advice().textContent || "";
        expect(text).toContain("Try adjusting your search keyword to view more opportunities.");
        expect(text).toContain("Your country filter is set in your saved preferences; change it in Settings.");
        // The defect itself: a country "filter" named as if it were a control on this page.
        expect(text).not.toMatch(/country filters/);
      },
      { timeout: 15000 },
    );
  }, 40000);

});
