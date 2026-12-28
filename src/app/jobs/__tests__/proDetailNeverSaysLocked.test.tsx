// @vitest-environment jsdom
// 28 Dec 2026, owner's own account: a paying Pro reader's per-job read failed and the page told them "Details are
// locked. Retry" over their own job detail. A failed read is not a verdict about the reader's plan, and the two failure
// modes - a 500 and a 403 - were rendering byte-identically because both arrived as the masked state.
//
// Two cells, because they are two claims: a Pro viewer is never told their details are locked, and the honest lock is
// still drawn for the reader it is true of.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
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

const USER = { id: "fx-user", email: "fixture@example.invalid" };
const lean = (i: number) => fixtureJob(i, { description: "", lean: true } as any);
const settle = () => waitFor(() => expect(screen.queryByText("Loading Positions...")).toBeNull(), { timeout: 10000 });

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  localStorage.clear();
  sessionStorage.clear();
  h.user = USER;
  h.transport = async () => page([lean(1)], false);
  window.history.replaceState(null, "", "/jobs");
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/jobs");
});

const openFirstCard = async () => {
  render(<JobsPage />);
  await flush();
  await settle();
  const cards = await screen.findAllByRole("heading", { name: /Fixture Analyst 1/ }, { timeout: 10000 });
  await act(async () => { fireEvent.click(cards[0]); await Promise.resolve(); });
  await flush();
};

describe("a Pro reader whose detail read did not answer", () => {
  it("is never told their details are locked, and is told the check failed instead", async () => {
    h.isPro = true;
    h.proDefinitive = true;
    h.byId = async () => null;
    h.byIdUnverified = true;
    await openFirstCard();

    // The claim the owner's screenshot made, and the one that must never be made to a paying reader.
    expect(screen.queryByText("Details are locked. Retry"), "a paying reader was told their own details are locked").toBeNull();
    expect(screen.queryByTestId("pro-unlock-error-banner"), "the lock banner was drawn for a failed read").toBeNull();
    // The honest sentence: the route's own wording for "we could not check your plan", with a retry beside it.
    expect(await screen.findByTestId("pro-check-failed-banner", {}, { timeout: 10000 })).toBeTruthy();
    expect(screen.getByText(/could not check your plan just now/i)).toBeTruthy();
    expect(screen.getByTestId("pro-check-retry-btn")).toBeTruthy();
  }, 25000);

  it("and a row the server really withheld still gets the honest lock, so the two states do not read alike", async () => {
    // The other half of "a 403 and a 500 must not render identically": a withheld row (`masked`) keeps the lock, and a
    // failed read (`unverified`) says the check failed. Same viewer, same tap - only the state differs.
    h.isPro = true;
    h.proDefinitive = true;
    h.byId = async () => null;
    h.byIdMasked = true;
    await openFirstCard();

    expect(await screen.findByTestId("pro-unlock-error-banner", {}, { timeout: 10000 })).toBeTruthy();
    expect(screen.getByText("Details are locked. Retry")).toBeTruthy();
    expect(screen.queryByTestId("pro-check-failed-banner"), "a withheld row was worded as a failed check").toBeNull();
  }, 25000);
});
