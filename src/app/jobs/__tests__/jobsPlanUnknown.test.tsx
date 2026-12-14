// @vitest-environment jsdom
// 14 Dec: while the billing answer was unknown the feed rendered the Pro shape (proFieldsVisible = isPro || !isProDefinitive),
// so a Free reader saw Pro furniture. Unknown must be silent: no Pro value and no locked placeholder in that window, and
// the real state once the answer lands. The read is held pending by never answering definitively, which is the same
// state a slow billing call leaves the page in.
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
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

// The wire carries "₹12L - ₹18L"; the card prints the compact spelling of the same value in its salary cell
// (src/lib/jobs/salaryCell.ts: the cell holds about 74px at 360). Matching what the card actually prints keeps the
// negative cases below meaningful - if the Pro value leaked while the plan was unread, they would find it.
const SALARY_CELL = "₹12-18L";
const settle = () => waitFor(() => expect(screen.queryByText("Loading Positions...")).toBeNull(), { timeout: 10000 });
const lockedSalary = () => screen.queryAllByLabelText("Salary locked").length;
const lockedLocation = () => screen.queryAllByLabelText("Location locked").length;
const salaryValues = () => screen.queryAllByText(SALARY_CELL).length;

beforeEach(() => {
  resetHarness();
  installBrowserStandIns();
  localStorage.clear();
  sessionStorage.clear();
  h.transport = async () => page([fixtureJob(1), fixtureJob(2)], false);
});
afterEach(() => cleanup());

describe("unknown plan renders neither the Pro value nor a lock", () => {
  it("held pending: no salary value and no locked placeholder on the cards", async () => {
    h.isPro = false;
    h.proDefinitive = false; // the billing read never answers definitively
    render(<JobsPage />);
    await flush();
    await settle();

    expect(screen.getAllByRole("heading", { name: /Fixture Analyst 1/ }).length).toBeGreaterThan(0);
    expect(salaryValues()).toBe(0);
    expect(lockedSalary()).toBe(0);
    expect(lockedLocation()).toBe(0);
  }, 20000);

  it("held pending: Pro-only filter chips are silent, not locked", async () => {
    h.isPro = false;
    h.proDefinitive = false;
    render(<JobsPage />);
    await flush();
    await settle();

    // A Pro-only control is not drawn at all while the plan is unread: no lock, no disabled chip.
    expect(screen.queryByLabelText("Company filter: Pro feature")).toBeNull();
    expect(screen.queryByLabelText("Hidden Jobs: Pro feature")).toBeNull();
    // A control a Free reader can use stays present and enabled.
    const allFilters = screen.getAllByRole("button", { name: /All Filters/i });
    expect(allFilters.length).toBeGreaterThan(0);
    expect(allFilters.every((el) => !(el as HTMLButtonElement).disabled)).toBe(true);
  }, 20000);

  it("resolves Free: the locked placeholders appear", async () => {
    h.isPro = false;
    h.proDefinitive = true;
    render(<JobsPage />);
    await flush();
    await settle();

    expect(lockedSalary()).toBeGreaterThan(0);
    expect(salaryValues()).toBe(0);
    // A definitive Free reader still sees the paid-only chip, locked.
    expect(screen.queryByLabelText("Company filter: Pro feature")).toBeTruthy();
  }, 20000);

  it("resolves Pro: the real value appears and nothing is locked", async () => {
    h.isPro = true;
    h.proDefinitive = true;
    render(<JobsPage />);
    await flush();
    await settle();

    expect(salaryValues()).toBeGreaterThan(0);
    expect(lockedSalary()).toBe(0);
  }, 20000);
});
