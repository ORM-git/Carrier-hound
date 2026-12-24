// @vitest-environment jsdom
// Row 179 (24 Dec 2026): on /jobs?salaryMin=250000&salaryMinCurrency=INR the Current filters panel read
// "Salary 2.5L+/year" while the Active strip chip read "Min Salary: $250k+". Same request, two labels, two currencies.
//
// The cause was not a missing formatter - salaryFloorLabel takes a currency and formats lakhs correctly - it was the
// currency this page handed it: resolveFloorCurrency has always accepted `requested` (the currency the request
// carries) and the page passed only `saved`, `country` and `countryCode`, so a floor sent as INR was labelled in
// whatever the profile or country resolved to. The cell below drives the chip, which is the surface nothing pinned:
// feedStateAgreement pins the panel, which is why the panel stayed right while the chip was wrong.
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

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  localStorage.clear();
  h.desktop = true;
  h.user = { id: "floor-currency-user", email: "fixture@example.invalid" };
  h.isPro = true;
  // A USD profile: without the request's own currency this reader's floor label falls to USD, which is the defect.
  h.prefs = { countryCode: "US", country: "United States", salaryCurrency: "USD" } as any;
  h.transport = async () => page([fixtureJob(1)], false, 1);
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/jobs");
});

describe("the salary floor chip names the currency the request carries", () => {
  it("prints a rupee floor in rupees, not in the profile's dollars", async () => {
    window.history.replaceState(null, "", "/jobs?salaryMin=250000&salaryMinCurrency=INR");
    render(<JobsPage />);
    await flush();
    await flush();

    // The chip inside the Active strip, named by its removal control's aria-label.
    const chip = screen.getByLabelText(/Remove salary filter/i).closest("span") as HTMLElement | null;
    expect(chip).not.toBeNull();
    const text = (chip!.textContent || "").trim();
    // Red on the code before the fix: "Min Salary: $250k+".
    expect(text, `chip text was: ${text}`).not.toContain("$");
    expect(text, `chip text was: ${text}`).toContain("2.5L");
  });
});
