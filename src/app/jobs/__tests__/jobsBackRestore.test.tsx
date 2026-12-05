// @vitest-environment jsdom
// Row 69: a guest taps a card (goes to the paywall, owner 5 Dec), presses Back: the same loaded list and scroll offset come back.
// Back is simulated the way the browser does it: the /jobs history entry keeps its state, the page mounts again.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { fixtureJob, flush, h, installBrowserStandIns, page, range, resetHarness } from "./jobsHarness";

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

const jobs = (ids: number[]) => ids.map((i) => fixtureJob(i));
const endless = async ({ page: p }: any) => page(jobs(range((p - 1) * 25 + 1, p * 25)), true);
const cardTitles = () => screen.queryAllByRole("heading", { level: 2 }).map((el) => el.textContent?.trim()).filter((t) => t?.startsWith("Fixture Analyst"));
const settle = () => waitFor(() => expect(screen.queryByText("Loading Positions...")).toBeNull(), { timeout: 10000 });

async function visit() {
  const view = render(<JobsPage />);
  await flush();
  await settle();
  return view;
}

let scrollTo: ReturnType<typeof vi.fn>;
beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  localStorage.clear();
  sessionStorage.clear();
  window.history.replaceState(null, "", "/jobs");
  h.transport = endless;
  scrollTo = vi.fn();
  (window as any).scrollTo = scrollTo;
  Object.defineProperty(window, "scrollY", { configurable: true, value: 4000 });
  Object.defineProperty(window, "requestAnimationFrame", { configurable: true, value: (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0) });
});
afterEach(() => cleanup());

describe("guest Back from a card tap (row 69)", () => {
  it("tap saves the list, Back remounts with the same rows, page and scroll offset and asks the server for nothing", async () => {
    await visit();
    const before = cardTitles();
    expect(before.length).toBeGreaterThanOrEqual(50);
    const callsBefore = h.calls.length;

    await act(async () => { fireEvent.click(screen.getAllByRole("heading", { level: 2, name: "Fixture Analyst 3" })[0]); });
    await flush();
    expect(h.router.push).toHaveBeenCalledWith("/pricing");
    expect(sessionStorage.getItem("cm_feed_back_v1")).toBeTruthy();
    expect(window.history.state).toHaveProperty("cmFeedSnap");

    cleanup(); // leaving /jobs
    await visit(); // Back: same history entry, state intact
    expect(h.calls.length).toBe(callsBefore); // no page-1 reload
    expect(cardTitles()).toEqual(before);
    await waitFor(() => expect(scrollTo).toHaveBeenCalledWith(0, 4000));
    // the feed still continues from where it was
    expect(h.calls.every((c) => c.page <= 3)).toBe(true);
  });

  it("a fresh visit (new history entry, no tag) loads page 1 and does not restore an old list", async () => {
    await visit();
    await act(async () => { fireEvent.click(screen.getAllByRole("heading", { level: 2, name: "Fixture Analyst 3" })[0]); });
    await flush();
    cleanup();
    window.history.replaceState(null, "", "/jobs"); // a new navigation to /jobs: no tag on the entry
    h.calls = [];
    await visit();
    expect(h.calls[0]?.page).toBe(1);
    expect(scrollTo).not.toHaveBeenCalledWith(0, 4000);
  });

  it("a different query (filters changed) never restores the saved list", async () => {
    await visit();
    await act(async () => { fireEvent.click(screen.getAllByRole("heading", { level: 2, name: "Fixture Analyst 3" })[0]); });
    await flush();
    cleanup();
    const snap = JSON.parse(sessionStorage.getItem("cm_feed_back_v1")!);
    snap.queryKey = "{\"other\":true}";
    sessionStorage.setItem("cm_feed_back_v1", JSON.stringify(snap));
    h.calls = [];
    await visit();
    expect(h.calls[0]?.page).toBe(1);
  });
});
