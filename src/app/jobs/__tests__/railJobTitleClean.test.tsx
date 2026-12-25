// @vitest-environment jsdom
// Row 254, live on buildId a5b7a85bdb27 (commit de084675a4), 25 Dec: a Bosch Group job detail listed
// "Head of Global Marketing_MPIN" and "HR Service Delivery Specialist_MPIN" in the Similar jobs rail, and four raw
// stored titles in "Other open jobs at <company>" (including "项目采购工程师_VM"), while the same page's header showed
// the cleaned "Type Script NodeJS Developer" and the API returned a cleaned title. So the cleaner ran on the header and
// on the API reads and not on the two rail renders: one posting, two titles, depending which read path drew it.
//
// These cells render the real detail through the page and fail if either rail goes back to printing the stored string.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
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
vi.mock("@/components/billing/ProUpgradeScreen", () => ({ default: () => <div data-testid="upgrade" /> }));

import JobsPage from "@/app/jobs/page";

const RAW_A = "Head of Global Marketing_MPIN";
const RAW_B = "HR Service Delivery Specialist_MPIN";

beforeAll(installBrowserStandIns);
beforeEach(() => { resetHarness(); localStorage.clear(); sessionStorage.clear(); h.user = { id: "rail-title-user", email: "fixture@example.invalid" }; h.isPro = true; });
afterEach(() => { cleanup(); window.history.replaceState(null, "", "/jobs"); });

async function openFirstCard() {
  await waitFor(() => expect(document.querySelector('[data-testid="job-card"]')).toBeTruthy());
  fireEvent.click(screen.getAllByRole("heading", { name: "Fixture Analyst 1" })[0]);
  await flush();
}

describe("a rail card prints the title a reader should see (row 254)", () => {
  it("the Similar jobs rail shows the stored title with its board reference code stripped", async () => {
    h.transport = async () => page([
      fixtureJob(1),
      fixtureJob(2, { title: RAW_A, category: "engineering" }),
      fixtureJob(3, { title: RAW_B, category: "engineering" }),
    ], false, 3);
    render(<JobsPage />);
    await flush();
    await openFirstCard();

    // The cleaned title, not the stored one, and nothing on the page still carries the reference code.
    await waitFor(() => expect(screen.getAllByText("Head of Global Marketing").length).toBeGreaterThan(0));
    expect(screen.getAllByText("HR Service Delivery Specialist").length).toBeGreaterThan(0);
    expect(document.body.textContent || "").not.toMatch(/_MPIN/);
  });

  it("a title with no reference code is left exactly as stored", async () => {
    // The strip is at the ends only and conservative: a real role name must survive the same render path untouched.
    // Three rows, like the cell above: a two-row pool did not put this card in the rail, and the rail is what this cell
    // is about - the failure was the setup, not the cleaner. Proved separately by running cleanJobTitle on this exact
    // string, which returns it unchanged (no underscore, no requisition token, no camel run to split).
    h.transport = async () => page([
      fixtureJob(1),
      fixtureJob(2, { title: "Senior Frontend Engineer (React)", category: "engineering" }),
      fixtureJob(3, { category: "engineering" }),
    ], false, 3);
    render(<JobsPage />);
    await flush();
    await openFirstCard();
    await waitFor(() => expect(screen.getAllByText("Senior Frontend Engineer (React)").length).toBeGreaterThan(0));
  });
});
