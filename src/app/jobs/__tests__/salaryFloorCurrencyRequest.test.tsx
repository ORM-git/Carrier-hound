// @vitest-environment jsdom
// The floor is a number plus the currency it is in, and both have to reach the feed. The sheet now offers lakh
// bands to an Indian reader, so the request must carry INR with them: a 12,00,000 floor sent as dollars is twelve
// lakh dollars, and every Indian listing leaves the page. The page-level suite covers what a component test cannot:
// the real preferences read, the real request payload, and the chip the reader sees afterwards.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, within } from "@testing-library/react";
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

async function mount(url: string) {
  window.history.replaceState(null, "", url);
  render(<JobsPage />);
  await act(async () => { await flush(); });
  await act(async () => { await flush(); });
}

const reader = (prefs: Record<string, unknown>) => ({
  roles: [],
  categories: [],
  employmentTypes: [],
  locations: [],
  remotePreference: "any",
  dailyDigestOptIn: false,
  onboardingCompleted: true,
  updatedAt: "2026-12-17T00:00:00.000Z",
  ...prefs,
});

const panel = () => {
  const section = screen.getByText("Current filters").closest("section");
  if (!section) throw new Error("Current filters panel not found");
  return within(section as HTMLElement);
};

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  h.desktop = true;
  localStorage.clear();
  sessionStorage.clear();
  h.user = { id: "salary-currency-user", email: "fixture@example.invalid" };
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/jobs");
});

describe("the salary floor travels with its currency", () => {
  it("sends INR for an Indian reader who never picked a currency", async () => {
    h.prefs = reader({ country: "India", countryCode: "IN" });
    await mount("/jobs?salaryMin=1200000");
    expect(h.calls.length).toBeGreaterThan(0);
    expect(h.calls[0].salaryCurrency).toBe("INR");
    expect(h.calls[0].salaryMin).toBe("1200000");
  });

  it("sends the currency the reader saved, even when their country would say otherwise", async () => {
    h.prefs = reader({ country: "India", countryCode: "IN", salaryCurrency: "GBP" });
    await mount("/jobs?salaryMin=120000");
    expect(h.calls[0].salaryCurrency).toBe("GBP");
  });

  it("keeps USD for a reader with no country and no currency, as before", async () => {
    h.prefs = reader({});
    await mount("/jobs?salaryMin=100000");
    expect(h.calls[0].salaryCurrency).toBe("USD");
  });

  it("prints the floor in the reader's currency on the Current filters panel", async () => {
    h.prefs = reader({ country: "India", countryCode: "IN" });
    await mount("/jobs?salaryMin=1200000");
    const p = panel();
    expect(p.getByText("Salary")).toBeTruthy();
    expect(p.getByText("₹12L+/year")).toBeTruthy();
  });

  it("prints the same floor in dollars for a reader whose currency is dollars", async () => {
    h.prefs = reader({ country: "United States", countryCode: "US" });
    await mount("/jobs?salaryMin=120000");
    expect(panel().getByText("$120k+/year")).toBeTruthy();
  });
});
