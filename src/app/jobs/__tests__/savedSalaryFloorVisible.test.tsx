// @vitest-environment jsdom
// Main, 19 Dec 2026: "a saved preference that is applied but not shown is worse than one that is not applied, because
// the reader has no way to discover or undo it... the test that matters is not 'the request carries the value' but 'the
// control displays the value the request carries'."
//
// The route applies the SAVED floor when the request names none, so a reader with min_salary 800000 had a floor
// filtering their feed and a Min Salary control reading "All". These pin both halves together: what the control says and
// what the request carries are the same number.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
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

async function mount(url: string) {
  window.history.replaceState(null, "", url);
  render(<JobsPage />);
  await act(async () => { await flush(); });
  await act(async () => { await flush(); });
}

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  h.desktop = true;
  h.isPro = true;
  localStorage.clear();
  sessionStorage.clear();
  h.user = { id: "saved-floor-user", email: "fixture@example.invalid" };
  h.transport = async () => page([fixtureJob(1)], false, 1);
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/jobs");
});

describe("a saved salary floor is shown by the control that applies it", () => {
  it("shows the saved floor in the Min Salary control instead of All", async () => {
    h.prefs = { minSalary: 800000, salaryCurrency: "INR", countryCode: "IN" } as any;
    await mount("/jobs");

    const control = screen.getByLabelText(/Min Salary filter:/);
    expect(control.getAttribute("aria-label")).not.toMatch(/:\s*All$/);
    expect(control.getAttribute("aria-label")).toMatch(/₹8L/);
  });

  it("sends the same number the control shows", async () => {
    h.prefs = { minSalary: 800000, salaryCurrency: "INR", countryCode: "IN" } as any;
    const seen: any[] = [];
    h.transport = async (opts: any) => { seen.push(opts); return page([fixtureJob(1)], false, 1); };
    await mount("/jobs");

    expect(String(seen[seen.length - 1]?.salaryMin)).toBe("800000");
  });

  it("lets a request of the reader's own win over the saved value", async () => {
    h.prefs = { minSalary: 800000, salaryCurrency: "INR", countryCode: "IN" } as any;
    const seen: any[] = [];
    h.transport = async (opts: any) => { seen.push(opts); return page([fixtureJob(1)], false, 1); };

    // Main, 19 Dec 2026: "the control never shows the saved floor at any point during the mount when the URL names
    // 250000 - assert across the render sequence, not just the final state." Recorded for every label the control
    // carries while the page mounts, because a floor that flashes and is replaced is still a floor the reader had no
    // chance to see. (The discriminating case for the seeding rule itself is in the salaryFloorSeed unit test: the
    // control does not render early enough for this sequence to catch the seeding decision on its own.)
    const labels: string[] = [];
    const record = () => {
      const el = document.querySelector('[aria-label^="Min Salary filter:"]');
      const label = el?.getAttribute("aria-label");
      if (label && labels[labels.length - 1] !== label) labels.push(label);
    };
    const observer = new MutationObserver(record);
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["aria-label"] });

    await mount("/jobs?salaryMin=250000");
    record();
    observer.disconnect();

    expect(String(seen[seen.length - 1]?.salaryMin)).toBe("250000");
    expect(screen.getByLabelText(/Min Salary filter:/).getAttribute("aria-label")).toMatch(/₹2.5L/);
    expect(labels.length).toBeGreaterThan(0);
    expect(labels.filter((l) => /₹8L/.test(l))).toEqual([]);
  });
});
