// @vitest-environment jsdom
// Owner decision, 14 Dec: a Min Salary floor keeps rows whose salary is unknown, and those rows say "Unlisted"
// in the salary slot so the reader can see why they survived a floor.
//
// The two halves were each pinned already - the filter keeps nulls (src/lib/salary/__tests__/minFilter.test.ts:47) and
// a Pro card with no salary says "Unlisted" (src/components/jobs/__tests__/salarySignedIn.test.tsx:34) - but
// nothing pinned them together at the surface the reader actually sees, which is where the floor and the slot meet.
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
  localStorage.clear();
  sessionStorage.clear();
  h.user = { id: "salary-floor-user", email: "fixture@example.invalid" };
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/jobs");
});

describe("a salary floor and the rows it keeps", () => {
  it("keeps a row with no salary and says Unlisted in its salary slot", async () => {
    // Pro sees the real salary slot. A non-Pro reader gets the locked placeholder on every row, which is a separate
    // owner rule (5 Dec, salarySignedIn.test.tsx) and not the one under test here.
    h.isPro = true;
    h.transport = async () => page([fixtureJob(1, { salary: undefined })], false, 1);
    await mount("/jobs?salaryMin=50000");

    const card = screen.getAllByTestId("job-card")[0];
    expect(card).toBeTruthy();
    expect(card.textContent).toContain("Unlisted");
  });

  it("does not say Unlisted for a row that has a salary", async () => {
    h.isPro = true;
    h.transport = async () => page([fixtureJob(2, { salary: "₹12L - ₹18L" })], false, 1);
    await mount("/jobs?salaryMin=50000");

    const card = screen.getAllByTestId("job-card")[0];
    // The rule this test protects is that a row with a salary never prints "Unlisted", and it still holds. The literal
    // "₹12L" was yesterday's spelling: the card's salary cell holds about 74px at 360, so it prints the compact form of
    // the same value ("₹12-18L", src/lib/jobs/salaryCell.ts) and keeps the full string in the cell's title. Asserting
    // the compact spelling still fails if the salary disappears, which is the defect the test was written for.
    expect(card.textContent).toContain("₹12-18L");
    // Scoped to the salary cell, not the whole card: the experience slot legitimately reads "Unlisted" for a posting
    // that states no years (23 Dec 2026), and a card-wide text query catches a cell this case is not about. The rule it
    // protects - a row with a real salary never reads as unknown - is unchanged.
    const salaryCell = card.querySelector('[data-fact="salary"]') ?? card.querySelector('[title*="₹"]');
    expect(salaryCell, "the salary cell must be findable so this assertion is about it").not.toBeNull();
    expect(salaryCell!.textContent || "").not.toContain("Unlisted");
    expect(salaryCell!.textContent || "").toContain("₹12-18L");
  });
});
