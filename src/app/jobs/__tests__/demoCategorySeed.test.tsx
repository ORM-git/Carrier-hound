// @vitest-environment jsdom
// 25 Dec 2026, from a signed-out walk of the live site: a fresh account confirmed its email, landed on "Pick a
// category", picked Engineering & Software, and the demo served engineering roles - while /jobs asked
// /api/jobs/recommended?page=1&pageSize=25&remotePreference=any&countryCode=IN with no category parameter at all and
// served General Manager, Airline Account Manager and HR titles. The Category control read "All" while the Filters
// badge said 1 and the active strip showed no chip. The pick was recorded in cm_demo_category (the cookie the
// middleware gate already reads) and this page read it back only on a demo arrival, so the feed never opened on the
// reader's own answer. These cells pin the read: the request carries the pick, the bar names it, an explicit URL pick
// wins, and the two vocabularies are never combined. (The state-only dismissal of a category the reader clears is not
// asserted here.)
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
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
import { DEMO_CATEGORY_NO_PICK } from "@/lib/demo/demoCategoryCookie";

const setPickedCategory = (value: string) => {
  document.cookie = `cm_demo_category=${encodeURIComponent(value)}; path=/`;
};
const clearPickedCategory = () => {
  document.cookie = "cm_demo_category=; path=/; max-age=0";
};

async function mount(url: string) {
  window.history.replaceState(null, "", url);
  render(<JobsPage />);
  await act(async () => { await flush(); });
  await act(async () => { await flush(); });
}

beforeEach(() => {
  resetHarness();
  installBrowserStandIns();
  h.desktop = true;
  localStorage.clear();
  sessionStorage.clear();
  clearPickedCategory();
  h.user = { id: "seed-user", email: "fixture@example.invalid" };
  h.prefs = { countryCode: "IN" };
  h.transport = async () => page([fixtureJob(1)], false, 1);
});

afterEach(() => {
  cleanup();
  clearPickedCategory();
  window.history.replaceState(null, "", "/jobs");
});

describe("the category the demo's category step recorded", () => {
  it("opens the feed on it: the request carries the pick", async () => {
    setPickedCategory("engineering");
    await mount("/jobs");
    await waitFor(() => expect(h.calls.some((c: any) => c.category === "engineering")).toBe(true), { timeout: 4000 });
  });

  it("and the bar names it instead of reading All", async () => {
    // The other half of the walk's report: the control said "All" while the badge said 1. A filter the request applies
    // and the bar does not name is the row-120 shape - the reader cannot see or remove what is narrowing the list.
    setPickedCategory("engineering");
    await mount("/jobs");
    await waitFor(() => expect(h.calls.length).toBeGreaterThan(0), { timeout: 4000 });
    expect(screen.getByLabelText(/job category filter/i).textContent).toMatch(/engineering/i);
  });

  it("a category in the URL is an explicit pick and wins", async () => {
    setPickedCategory("engineering");
    await mount("/jobs?category=sales");
    await waitFor(() => expect(h.calls.some((c: any) => c.category === "sales")).toBe(true), { timeout: 4000 });
    expect(h.calls.every((c: any) => c.category !== "engineering")).toBe(true);
  });

  it("SPEC 20 (a): a default is not a choice - the step answered without a pick seeds no filter", async () => {
    // The skip button now stores the no-pick sentinel instead of the default. The reader still lands on /jobs (the
    // gate needs a cookie to serve it) and the demo window still opens on the default, but the feed carries no
    // category and the control does not claim one: the badge-says-one-over-All defect, closed at the source.
    setPickedCategory(DEMO_CATEGORY_NO_PICK);
    await mount("/jobs");
    await waitFor(() => expect(h.calls.length).toBeGreaterThan(0), { timeout: 4000 });
    expect(h.calls.every((c: any) => !c.category)).toBe(true);
    expect(screen.getByLabelText(/job category filter/i).textContent).not.toMatch(/engineering/i);
  });

  it("SPEC 20 (c): the picker and the non-picker, side by side", async () => {
    // One cell for the pair, because the decision is a difference and two separate cells cannot disagree with each
    // other. First the picker: the request carries it. Then the reader who only continued: nothing is carried.
    setPickedCategory("engineering");
    await mount("/jobs");
    await waitFor(() => expect(h.calls.some((c: any) => c.category === "engineering")).toBe(true), { timeout: 4000 });

    cleanup();
    resetHarness();
    installBrowserStandIns();
    h.desktop = true;
    h.user = { id: "seed-user", email: "fixture@example.invalid" };
    h.prefs = { countryCode: "IN" };
    h.transport = async () => page([fixtureJob(1)], false, 1);
    setPickedCategory(DEMO_CATEGORY_NO_PICK);
    await mount("/jobs");
    await waitFor(() => expect(h.calls.length).toBeGreaterThan(0), { timeout: 4000 });
    expect(h.calls.every((c: any) => !c.category)).toBe(true);
  });

  it("a taxonomy pick is never combined with the recorded category", async () => {
    // The two vocabularies are alternatives on the bar itself (JobFilterBar.tsx:588): sending both ANDs a legacy slug
    // with a taxonomy column and returns nothing.
    setPickedCategory("engineering");
    await mount("/jobs?jobFunctionCategory=Healthcare");
    await waitFor(() => expect(h.calls.some((c: any) => c.jobFunctionCategory === "Healthcare")).toBe(true), { timeout: 4000 });
    expect(h.calls.every((c: any) => !c.category)).toBe(true);
  });

});
