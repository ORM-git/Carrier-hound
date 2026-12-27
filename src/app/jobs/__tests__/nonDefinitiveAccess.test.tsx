// @vitest-environment jsdom
// A billing answer that has not landed is not "Free" and it is not "Pro" either. Two rules hold while the
// read is non-definitive (owner decision, 14 Dec):
//   1. The plan-gated slots are SILENT ABOUT VALUES: no salary or location value may appear while the plan is
//      unread. The blurred placeholder is now drawn in that window (owner, 19 Dec, via main: a blank place and a
//      blank pay cell read as "this posting states neither", so they are blurred the way the company name already
//      is). That supersedes the 14 Dec reading of the same rule, which kept the slots empty because "a lock that
//      unlocks is its own flash of a wrong claim": the flash is accepted now, because it is bounded by the billing
//      call and it tells the truth about what is being withheld. jobsPlanUnknown's "resolves Pro" cell is the
//      proof it is bounded.
//   2. Apply stays visible, enabled and pointed at the employer in every plan state, unknown included. A
//      reader whose plan is unread must never lose the primary action, and must never be sent to the paywall
//      for it. Hiding Apply is a worse outcome than the flash the silent state prevents.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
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
  sessionStorage.clear();
  h.user = { id: "u-unknown-plan", email: "payer@example.invalid" };
  h.transport = async () => page([fixtureJob(1)], false);
  h.byId = async () => fixtureJob(1);
});
afterEach(cleanup);

describe("a non-definitive billing read is not Free on /jobs", () => {
  it("the feed's plan-gated slots hold no value and draw the blurred placeholder", async () => {
    h.isPro = false;
    h.proDefinitive = false;
    window.history.replaceState(null, "", "/jobs");
    render(<JobsPage />);
    await flush();

    expect(screen.getAllByRole("heading", { name: "Fixture Analyst 1" }).length).toBeGreaterThan(0);
    // 19 Dec (owner, via main): the place and the pay blur in that window instead of going blank - one card, drawn
    // in the laptop and the phone layout.
    expect(screen.queryAllByLabelText("Salary locked")).toHaveLength(2);
    expect(screen.queryAllByLabelText("Location locked")).toHaveLength(2);
    // The leak detector, unchanged: no value may reach the page while the plan is unread.
    expect(screen.queryAllByText("₹12L - ₹18L")).toHaveLength(0);
  });

  it("Apply stays present and enabled in all three plan states", async () => {
    for (const [isPro, proDefinitive] of [[false, false], [false, true], [true, true]] as const) {
      cleanup();
      resetHarness();
      h.user = { id: "u-unknown-plan", email: "payer@example.invalid" };
      h.transport = async () => page([fixtureJob(1)], false);
      h.byId = async () => fixtureJob(1);
      h.isPro = isPro;
      h.proDefinitive = proDefinitive;
      window.history.replaceState(null, "", "/jobs");
      render(<JobsPage />);
      await flush();

      const apply = screen.getAllByRole("button", { name: /^Apply$/i }).concat(
        screen.queryAllByRole("link", { name: /^Apply$/i })
      );
      expect(apply.length, `Apply missing for isPro=${isPro} definitive=${proDefinitive}`).toBeGreaterThan(0);
      expect(apply.every((el) => !(el as HTMLButtonElement).disabled)).toBe(true);
      // No lock on the primary action while the plan is unread: unknown is silent, not "locked".
      if (!proDefinitive) expect(apply.every((el) => !el.querySelector(".lucide-lock"))).toBe(true);
    }
  });

  it("a tap on an unread plan shows neither the listing nor the paywall", async () => {
    // Moved 15 Dec, subject unchanged. This used to stand on the detail page and assert that its Apply did not open
    // the paywall while billing had not answered. The detail is Pro's alone now, so the same rule is asserted where a
    // reader actually meets it: a tap with an unread plan is answered with the skeleton, and nothing else - the
    // listing is not handed to a reader who may be Free, and the paywall is not handed to a reader who may be Pro.
    h.isPro = false;
    h.proDefinitive = false;
    window.history.replaceState(null, "", "/jobs");
    render(<JobsPage />);
    await flush();

    const cards = await screen.findAllByTestId("job-card", undefined, { timeout: 10000 });
    fireEvent.click(cards[0]);
    await flush();

    expect(screen.getByTestId("job-detail-skeleton")).toBeTruthy();
    expect(screen.queryByTestId("job-tap-upgrade-screen")).toBeNull();
    expect(screen.queryByText("Upgrade to Career Monke Pro")).toBeNull();
    expect(screen.queryByRole("heading", { name: "Fixture Analyst 1", level: 1 })).toBeNull();
  });

  it("a definitive Free answer still locks the feed", async () => {
    h.isPro = false;
    h.proDefinitive = true;
    window.history.replaceState(null, "", "/jobs");
    render(<JobsPage />);
    await flush();

    expect(screen.getAllByRole("heading", { name: "Fixture Analyst 1" }).length).toBeGreaterThan(0);
    expect(screen.getAllByLabelText("Salary locked").length).toBeGreaterThan(0);
  });
});
