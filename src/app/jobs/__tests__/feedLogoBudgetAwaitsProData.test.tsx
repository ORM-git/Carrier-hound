// @vitest-environment jsdom
// The #44 auto-hidden-fetch budget exists to find a page that has a logo. It cannot do that for a row the client has
// not been told the employer for yet: those arrive with the employer masked, so the next page is masked the same way.
// On the 11 Dec cold load the budget spent three full pool reads on exactly that, which is the 49-second blank window.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { fixtureJob, flush, h, installBrowserStandIns, page, resetHarness } from "./jobsHarness";
vi.mock("@/lib/jobs/service", async () => (await import("./jobsHarness")).jobsServiceMock());
vi.mock("@/lib/auth/session", async () => (await import("./jobsHarness")).sessionMock());
vi.mock("@/lib/billing/subscription", async () => (await import("./jobsHarness")).billingMock());
vi.mock("@/lib/tracker/storage", async () => (await import("./jobsHarness")).trackerMock());
vi.mock("@/lib/resume/storage", async () => (await import("./jobsHarness")).resumeStorageMock());
vi.mock("next/navigation", async () => (await import("./jobsHarness")).navigationMock());
vi.mock("@/lib/analytics/funnel", async () => (await import("./jobsHarness")).funnelMock());
vi.mock("@/lib/supabase/client", async () => (await import("./jobsHarness")).supabaseClientMock());
vi.mock("react-toastify", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), error2: vi.fn(), info: vi.fn() }) }));

import JobsPage from "@/app/jobs/page";

// The masked mapper's placeholder: a row that has not been through the Pro unlock yet.
const MASKED = { company: "Verified Employer", logoUrl: null as any, companyLogoUrl: null as any, companyDomain: null as any };

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  localStorage.clear();
  window.history.replaceState(null, "", "/jobs");
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/jobs");
});

describe("the auto-hidden-fetch budget", () => {
  // The harness's own page look-ahead fills the viewport, so total requests say nothing about the budget. What the
  // budget adds is pages beyond the initial refill, which is how jobsLogoHidePolicy.test.tsx measures it too.
  const pagesBeyondInitial = (pages: number[]) => pages.filter((p) => p > 3).length;

  it("does not spend a page on rows that are only waiting on their Pro data", async () => {
    h.isPro = true;
    h.proDefinitive = true;
    h.desktop = true;
    const pagesAsked: number[] = [];
    h.transport = async (opts: any) => {
      const pg = Number(opts?.page ?? 1);
      pagesAsked.push(pg);
      return page([fixtureJob(pg * 10 + 1, MASKED), fixtureJob(pg * 10 + 2, MASKED)], true, 1000);
    };
    render(<JobsPage />);
    for (let i = 0; i < 22; i++) await flush();
    // The next page would be masked exactly the same way, so there is nothing for the budget to find.
    expect(pagesBeyondInitial(pagesAsked)).toBe(0);
  });

  it("still spends the budget when the hiding is resolved: real employer, no logo source", async () => {
    h.isPro = true;
    h.proDefinitive = true;
    h.desktop = true;
    const pagesAsked: number[] = [];
    h.transport = async (opts: any) => {
      const pg = Number(opts?.page ?? 1);
      pagesAsked.push(pg);
      return page([fixtureJob(pg * 10 + 1, { companyDomain: null, applyUrl: "" }), fixtureJob(pg * 10 + 2, { companyDomain: null, applyUrl: "" })], true, 1000);
    };
    render(<JobsPage />);
    for (let i = 0; i < 22; i++) await flush();
    // The rows carry a real employer and no logo source: the policy hid them for good, so the budget looks ahead.
    expect(pagesBeyondInitial(pagesAsked)).toBe(3);
  });
});
