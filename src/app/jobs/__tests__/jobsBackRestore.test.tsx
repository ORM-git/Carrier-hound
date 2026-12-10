// @vitest-environment jsdom
// Row 69, updated for the owner-ordered flow (5 Dec): a guest taps a card and now gets the in-place
// upgrade screen instead of leaving /jobs. "Back to all jobs" must return to the same loaded rows
// and the same scroll offset without asking the server for anything. The fresh-visit and
// different-query cases keep guarding the mount-time snapshot restore.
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
// Stubbed like radar/access.test.tsx so this suite stays about the back/restore flow. The stub keeps
// the in-card back control (ProLockScreen's onBack) because returning to the list is what is under test.
vi.mock("@/components/billing/ProLockScreen", () => ({
  default: ({ onBack }: { onBack?: () => void }) => (
    <div data-testid="upgrade">
      <button type="button" onClick={onBack}>Back to all jobs</button>
    </div>
  ),
}));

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
  it("tap shows the upgrade screen, Back to all jobs returns to the same rows and scroll offset and asks the server for nothing", async () => {
    await visit();
    const before = cardTitles();
    expect(before.length).toBeGreaterThanOrEqual(50);
    const callsBefore = h.calls.length;

    await act(async () => { fireEvent.click(screen.getAllByRole("heading", { level: 2, name: "Fixture Analyst 3" })[0]); });
    await flush();
    // Owner, 5 Dec: the guest tap no longer leaves /jobs; the upgrade screen opens in place.
    expect(screen.getByTestId("job-tap-upgrade-screen")).toBeTruthy();
    expect(h.router.push).not.toHaveBeenCalled();
    expect(sessionStorage.getItem("cm_feed_back_v1")).toBeNull();

    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Back to all jobs" })); });
    await flush();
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
    expect(screen.getByTestId("job-tap-upgrade-screen")).toBeTruthy();
    cleanup();
    window.history.replaceState(null, "", "/jobs"); // a new navigation to /jobs: no tag on the entry
    h.calls = [];
    await visit();
    expect(h.calls[0]?.page).toBe(1);
    expect(scrollTo).not.toHaveBeenCalledWith(0, 4000);
  });

  it("a different query (filters changed) never restores the saved list", async () => {
    // The old guest-tap saver is gone with the flow change, so seed a snapshot for some other query
    // directly: the mount-time guard must still refuse a snapshot whose queryKey does not match.
    const { saveFeedSnapshot } = await import("@/lib/jobs/feedBackRestore");
    saveFeedSnapshot({
      queryKey: "{\"other\":true}",
      rows: jobs(range(1, 25)),
      loadedPage: 1,
      hasNextPage: true,
      totalCount: 100,
      totalCountScope: "matched",
      scrollY: 4000,
    });
    h.calls = [];
    await visit();
    expect(h.calls[0]?.page).toBe(1);
  });
});
