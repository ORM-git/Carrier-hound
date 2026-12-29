// @vitest-environment jsdom
/**
 * Row 471: a failed description read is not a paywall (main, 28 Dec 2026).
 *
 * The detail's banner said "Details are locked" for every `proUnlockError`, so a Pro reader whose read came back 500 was
 * told their plan did not cover the posting. That is a refusal to someone who was never offered the thing, and it is a
 * different defect from a 403 - only one of the two is about money. The failure now reuses the sentence the page already
 * has for a failed description read, so no new reader-facing copy is introduced.
 */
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

const FAILURE_SENTENCE = "We couldn't load this posting's description just now.";
const settle = () => waitFor(() => expect(screen.queryByText("Loading Positions...")).toBeNull(), { timeout: 10000 });

async function openDetailWith(proUnlockError: any) {
  h.isPro = true;
  h.proDefinitive = true;
  h.transport = async () => page([fixtureJob(1, { description: "", lean: true } as any)], false);
  h.byId = async () => fixtureJob(1, { description: "", lean: true, proUnlockError } as any);
  window.history.replaceState(null, "", "/jobs");
  render(<JobsPage />);
  await flush();
  await settle();
  // The card opens the detail; the banner lives there.
  const cards = await screen.findAllByRole("heading", { name: /Fixture Analyst 1/ }, { timeout: 10000 });
  await act(async () => {
    fireEvent.click(cards[0]);
    await Promise.resolve();
  });
  await flush();
}

beforeEach(() => {
  resetHarness();
  installBrowserStandIns();
  localStorage.clear();
  sessionStorage.clear();
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/jobs");
});

describe("row 471: the detail's banner says which failure it is", () => {
  it("a 500 is a failed read, not a lock", async () => {
    await openDetailWith({ status: 500, message: "boom" });
    const failed = screen.queryByTestId("pro-unlock-failed");
    expect(failed, "the failed read was worded as a lock").toBeTruthy();
    expect(failed!.textContent).toContain(FAILURE_SENTENCE);
    expect(screen.queryByTestId("pro-unlock-locked")).toBeNull();
  });

  it("the failed read offers a retry, not just a sentence", async () => {
    // Row 471's close has two halves: the check-failed banner AND a retry. The banner is asserted above; this is the
    // half that was never pinned.
    await openDetailWith({ status: 500, message: "boom" });
    expect(screen.getByTestId("pro-unlock-failed")).toBeTruthy();
    expect(screen.queryByTestId("pro-unlock-retry-btn"), "a failed read with no way to ask again").toBeTruthy();
  });

  it("a row carrying the old boolean keeps the lock wording", async () => {
    // `proUnlockError: true` predates the status and means what it always meant. Rows still arrive that way (the
    // Similar rail reads the flag as a lock signal), so the split must not reword them.
    await openDetailWith(true);
    const locked = screen.queryByTestId("pro-unlock-locked");
    expect(locked, "an old-shape lock row was reworded as a failure").toBeTruthy();
    expect(locked!.textContent).toMatch(/Details are locked/);
  });

  it("a 403 is still the lock, unchanged", async () => {
    await openDetailWith({ status: 403 });
    const locked = screen.queryByTestId("pro-unlock-locked");
    expect(locked, "the real lock lost its wording").toBeTruthy();
    expect(locked!.textContent).toMatch(/Details are locked/);
    expect(screen.queryByTestId("pro-unlock-failed")).toBeNull();
  });
});
