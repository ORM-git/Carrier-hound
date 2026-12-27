// @vitest-environment jsdom
// 13 Dec: tapping a card whose detail read comes back withheld used to open a lean row - title, company, chips - with
// no description and no explanation, which is indistinguishable from a broken page. The row now keeps the locked
// banner the detail view already owns, so the state explains itself. No new copy, no new component.
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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

const lean = (i: number) => fixtureJob(i, { description: "", lean: true } as any);
const settle = () => waitFor(() => expect(screen.queryByText("Loading Positions...")).toBeNull(), { timeout: 10000 });

beforeEach(() => {
  resetHarness();
  installBrowserStandIns();
  localStorage.clear();
  sessionStorage.clear();
  h.isPro = true;
  h.transport = async () => page([lean(1)], false);
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/jobs");
});

describe("a withheld detail explains itself", () => {
  it("masked: the locked banner shows and the row is not called missing", async () => {
    h.byId = async () => null;
    h.byIdMasked = true;
    window.history.replaceState(null, "", "/jobs");
    render(<JobsPage />);
    await flush();
    await settle();
    // Desktop and phone cards both render in jsdom; either opens the same detail.
    const cards = await screen.findAllByRole("heading", { name: /Fixture Analyst 1/ }, { timeout: 10000 });
    await act(async () => {
      fireEvent.click(cards[0]);
      await Promise.resolve();
    });
    await flush();

    expect(await screen.findByTestId("pro-unlock-error-banner", {}, { timeout: 10000 })).toBeTruthy();
    expect(screen.getByText("Details are locked. Retry")).toBeTruthy();
    expect(screen.queryByText(/not found|no longer available/i)).toBeNull();
  }, 20000);

  // Owner, 27 Dec 2026: the tapped row has no description because the list leaves it out. The page said that the posting
  // had none while the read was still running, and "Job descriptions are part of Pro." to a Pro reader when it failed.
  it.each([["withheld", true], ["not found", false]])("a tap shows loading while the read runs, and then says that it did not load: %s", async (_name, masked) => {
    let answer: (job: null) => void = () => {};
    h.byId = () => new Promise((resolve) => { answer = resolve; });
    h.byIdMasked = masked;
    window.history.replaceState(null, "", "/jobs");
    render(<JobsPage />);
    await flush();
    await settle();
    const cards = await screen.findAllByRole("heading", { name: /Fixture Analyst 1/ }, { timeout: 10000 });
    await act(async () => { fireEvent.click(cards[0]); });
    expect(await screen.findByTestId("detail-description-loading", {}, { timeout: 10000 })).toBeTruthy();
    expect(screen.queryByText(/didn't include a description/)).toBeNull();

    await act(async () => { answer(null); });
    await flush();
    expect(await screen.findByText("We couldn't load this posting's description just now.", {}, { timeout: 10000 })).toBeTruthy();
    expect(screen.queryByTestId("detail-description-loading")).toBeNull();
    expect(screen.queryByText("Job descriptions are part of Pro.")).toBeNull();
  }, 20000);
});
