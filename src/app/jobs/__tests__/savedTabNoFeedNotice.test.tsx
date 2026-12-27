// @vitest-environment jsdom
/**
 * The feed's degraded notice describes the feed's answer, so it may not sit over the Saved list.
 *
 * Live, 20 Dec 2026, build e4e215e25a0a: with the Saved tab open the page read "This list shows the newest jobs rather
 * than your ranked matches. Try again" above the reader's own saved job. The sentence was false about that list - it is
 * neither ranked nor the newest rows, it is the reader's tracker - and its Try again refetched the feed rather than the
 * saved list. The saved, liked and applied tabs are built from tracker records, not from the feed response this notice
 * belongs to.
 */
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
  window.history.replaceState(null, "", "/jobs");
  h.user = { id: "fx-free", email: "free@example.invalid" };
  h.isPro = false;
});
afterEach(() => {
  cleanup();
});

const savedTab = () => {
  const button = screen.getAllByRole("button").find((b) => /^Saved/.test((b.textContent || "").trim()));
  if (!button) throw new Error("no Saved tab");
  return button;
};

describe("the feed's degraded notice and the Saved list", () => {
  it("stays on the feed and does not follow the reader to the Saved tab", async () => {
    // A saved job the reader can see, so the Saved list is not empty: the notice's own render gate needs rows, and an
    // empty list would make this pass for the wrong reason.
    h.apps = [{ id: "tracked-1", jobId: "1", stage: "saved" }];
    h.byId = async (id: string) => (id === "1" ? fixtureJob(1) : null);
    h.transport = async () => ({
      ...page([fixtureJob(1), fixtureJob(2)], false, 2),
      widerSet: true,
      degradedReason: "deadline-fallback",
    });
    render(<JobsPage />);
    await flush();

    // The notice is correct on the feed: that answer is the newest rows rather than the reader's ranking.
    expect(await screen.findByTestId("feed-degraded-deadline")).not.toBeNull();

    fireEvent.click(savedTab());
    await flush();

    // On the Saved list it would be a false sentence about a list the feed did not serve.
    expect(screen.queryByTestId("feed-degraded-deadline")).toBeNull();
    expect(screen.queryByTestId("feed-degraded-retry")).toBeNull();
  });
});
