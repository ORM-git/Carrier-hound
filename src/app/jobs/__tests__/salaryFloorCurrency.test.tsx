// @vitest-environment jsdom
/**
 * Owner-reported, 18 Dec 2026, on an INR profile: the Min Salary control was a USD slider and the request carried
 * `minSalary=250000&country_code=IN` with no currency at all, so the server read a rupee figure as dollars. The page
 * now resolves one currency for the floor - what the request said, then the profile, then the profile's country, then
 * USD - and uses it for the slider, the chip and every search it sends.
 */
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
const last = () => h.calls[h.calls.length - 1];

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  h.desktop = true;
  localStorage.clear();
  sessionStorage.clear();
  h.user = { id: "salary-currency-user", email: "fixture@example.invalid" };
  h.isPro = true;
  h.transport = async () => page([fixtureJob(1)], false, 1);
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/jobs");
});

describe("the currency a salary floor is read in", () => {
  it("sends the profile's country currency when the profile saved none", async () => {
    // The reported case: country IN, no salary_currency, so the request used to say nothing and the server read dollars.
    h.prefs = { country: "India", countryCode: "IN" };
    await mount("/jobs?salaryMin=250000");
    expect(last().salaryMin).toBe("250000");
    expect(last().salaryCurrency).toBe("INR");
  });

  it("prefers the currency the profile actually saved", async () => {
    h.prefs = { country: "India", countryCode: "IN", salaryCurrency: "USD" };
    await mount("/jobs?salaryMin=250000");
    expect(last().salaryCurrency).toBe("USD");
  });

  it("reads rupees when the profile names neither a country nor a currency", async () => {
    // This cell used to assert null here, and null is what the floor then read as dollars. The contract changed on
    // 20 Dec 2026: the feed defaults to India (owner, 19 Dec 2026, "Kardoo india"), and the floor resolves its country
    // through the same resolver, so a reader who names nothing is on an INR feed and an INR floor. The assertion is
    // inverted because the rule inverted, not because it was in the way.
    h.prefs = {};
    await mount("/jobs?salaryMin=250000");
    expect(last().salaryCurrency).toBe("INR");
  });

  it("reads the chip in the reader's currency, not dollars", async () => {
    h.prefs = { country: "India", countryCode: "IN" };
    await mount("/jobs?salaryMin=250000");
    // The active-filter summary the reader sees: the floor, in rupees.
    expect(screen.getAllByText("₹2.5L+/year").length).toBeGreaterThan(0);
  });
});
