// @vitest-environment jsdom
// Row 69, updated for the owner-ordered flow (5 Dec): a guest taps a card and now gets the in-place
// upgrade screen instead of leaving /jobs. "Back to all jobs" must return to the same loaded rows
// and the same scroll offset without asking the server for anything. The fresh-visit and
// different-query cases keep guarding the mount-time snapshot restore.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { fixtureJob, flush, h, installBrowserStandIns, io, page, range, resetHarness } from "./jobsHarness";

vi.mock("@/lib/jobs/service", async () => (await import("./jobsHarness")).jobsServiceMock());
vi.mock("@/lib/auth/session", async () => (await import("./jobsHarness")).sessionMock());
vi.mock("@/lib/billing/subscription", async () => (await import("./jobsHarness")).billingMock());
vi.mock("@/lib/tracker/storage", async () => (await import("./jobsHarness")).trackerMock());
vi.mock("@/lib/resume/storage", async () => (await import("./jobsHarness")).resumeStorageMock());
vi.mock("next/navigation", async () => (await import("./jobsHarness")).navigationMock());
vi.mock("@/lib/analytics/funnel", async () => (await import("./jobsHarness")).funnelMock());
vi.mock("@/lib/supabase/client", async () => (await import("./jobsHarness")).supabaseClientMock());
vi.mock("react-toastify", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn() }) }));
// Stubbed like radar/access.test.tsx so this suite stays about the back/restore flow.
vi.mock("@/components/billing/ProUpgradeScreen", () => ({
  default: () => <div data-testid="upgrade" />,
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
  it("tap goes to the pricing page with the feed as the way back, and asks the server for nothing", async () => {
    // Owner, 17 Dec 2026: a locked card tap leaves /jobs for the pricing page instead of opening the upgrade screen
    // in place. The feed is still the way back, through next=, so a confirmed payment returns the reader to it.
    await visit();
    const before = cardTitles();
    expect(before.length).toBeGreaterThanOrEqual(50);
    const callsBefore = h.calls.length;

    await act(async () => { fireEvent.click(screen.getAllByRole("heading", { level: 2, name: "Fixture Analyst 3" })[0]); });
    await flush();
    expect(h.router.push).toHaveBeenCalledWith(expect.stringMatching(/^\/pricing\?next=%2Fjobs%3Fid%3D/));
    expect(screen.queryByTestId("job-tap-upgrade-screen")).toBeNull();
    expect(h.calls.length).toBe(callsBefore); // the tap itself asks the server for nothing
  });

  it("a fresh visit (new history entry, no tag) loads page 1 and does not restore an old list", async () => {
    await visit();
    await act(async () => { fireEvent.click(screen.getAllByRole("heading", { level: 2, name: "Fixture Analyst 3" })[0]); });
    await flush();
    expect(h.router.push).toHaveBeenCalledWith(expect.stringMatching(/^\/pricing\?next=%2Fjobs%3Fid%3D/));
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
      q: "{\"other\":true}",
      r: jobs(range(1, 25)),
      p: 1,
      n: true,
      s: 4000,
    });
    h.calls = [];
    await visit();
    expect(h.calls[0]?.page).toBe(1);
  });

  it("the Back to jobs return lands on the list at the row the reader tapped", async () => {
    // Owner, 20 Dec 2026: tapped a card, went to pricing, tapped Back to jobs and got that job's detail, or the top of
    // the feed. The feed saves itself on the way out, and the control's link carries ?resume=1 because a Link is a push
    // that replaces the history entry the snapshot is tagged on.
    await visit();
    await act(async () => { fireEvent.click(screen.getAllByRole("heading", { level: 2, name: "Fixture Analyst 3" })[0]); });
    await flush();
    expect(h.router.push).toHaveBeenCalledWith(expect.stringMatching(/^\/pricing\?next=%2Fjobs%3Fid%3D/));

    console.log("SNAP_BEFORE_UNMOUNT:", Boolean(sessionStorage.getItem("cm_feed_back_v1")));
    cleanup();
    console.log("SNAP_AFTER_UNMOUNT:", (sessionStorage.getItem("cm_feed_back_v1") || "").slice(0, 120));
    window.history.replaceState(null, "", "/jobs?resume=1"); // the Back to jobs link: a push, no tag on this entry
    h.calls = [];
    await visit();

    expect(h.calls.length).toBe(0); // the rows came back from the snapshot, not from page 1
    expect(cardTitles().length).toBeGreaterThanOrEqual(50);
    expect(scrollTo).toHaveBeenCalledWith(0, 4000); // the row he tapped is on screen
    expect(window.location.search).toBe(""); // the marker is spent: a reload is a reload

    cleanup();
    window.history.replaceState(null, "", "/jobs");
    h.calls = [];
    await visit();
    expect(h.calls[0]?.page).toBe(1);
  }, 20000);


  // 21 Dec 2026: the snapshot carried rows, page, hasNext and scroll but NOT the continuation cursor, and the restore
  // nulled it (page.tsx:2199). A reader who scrolled, tapped a card and came back therefore resumed by PAGE NUMBER,
  // which the server turns into an OFFSET: measured on production, 6.7ms at offset 0, 61ms at 100, and
  // 23,610-27,223ms from 250 up, against 45ms for the same page by cursor. These two cells are the ones that can fail
  // on the old code: the first reads the snapshot the tap wrote, the second reads the request the return makes.
  it("the snapshot a tap writes carries the cursor the list was holding", async () => {
    h.transport = async ({ page: p }: any) => page(jobs(range((p - 1) * 25 + 1, p * 25)), true, 100, `cur-${p}`);
    await visit();
    // One load-more puts a cursor in the client's hand; without it there is nothing to restore.
    await act(async () => { fireEvent.scroll(window); });
    await flush();
    await waitFor(() => expect(h.calls.length).toBeGreaterThan(1), { timeout: 10000 });
    await act(async () => { fireEvent.click(screen.getAllByRole("heading", { level: 2, name: /^Fixture Analyst/ })[0]); });
    await flush();
    const snap = JSON.parse(sessionStorage.getItem("cm_feed_back_v1") || "null");
    expect(snap, "the tap writes a snapshot").not.toBeNull();
    expect(snap.c, "the snapshot keeps the cursor, not just the page number").toBe(`cur-${h.calls.length}`);
  });

  it("the load-more after a return continues from the restored cursor, not a page number", async () => {
    // A snapshot restore answers from storage and asks the server for nothing (the cell above proves that), so the
    // cursor's job is the FIRST load-more after the return: with it the server does a keyset seek, without it the
    // same request becomes OFFSET 75 and up, which is the 23-second path measured on production.
    h.transport = async ({ page: p }: any) => page(jobs(range((p - 1) * 25 + 1, p * 25)), true, 100, `cur-${p}`);
    await visit();
    await act(async () => { fireEvent.scroll(window); });
    await flush();
    await waitFor(() => expect(h.calls.length).toBeGreaterThan(1), { timeout: 10000 });
    await act(async () => { fireEvent.click(screen.getAllByRole("heading", { level: 2, name: /^Fixture Analyst/ })[0]); });
    await flush();
    const snap = JSON.parse(sessionStorage.getItem("cm_feed_back_v1") || "null");
    cleanup();
    window.history.replaceState(null, "", "/jobs?resume=1");
    h.calls = [];
    await visit();
    expect(h.calls.length, "the return itself is served from the snapshot").toBe(0);
    await act(async () => { io.enter(); });
    await flush();
    await waitFor(() => expect(h.calls.length).toBeGreaterThan(0), { timeout: 10000 });
    // Truthy first: on the old code both sides are undefined and a bare equality would pass while seeing nothing.
    expect(h.calls[0].cursor, "the continuation sends a cursor at all").toBeTruthy();
    expect(h.calls[0].cursor, "the continuation resumes from the restored cursor").toBe(snap.c);
  }, 20000);

  it("a snapshot older than the window is not restored, even on a return link", async () => {
    await visit();
    await act(async () => { fireEvent.click(screen.getAllByRole("heading", { level: 2, name: "Fixture Analyst 3" })[0]); });
    await flush();
    cleanup();
    // Age the very snapshot the page saved, past its half hour.
    const { saveFeedSnapshot } = await import("@/lib/jobs/feedBackRestore");
    const raw = JSON.parse(sessionStorage.getItem("cm_feed_back_v1") || "{}");
    const { id: _id, a: _a, ...rest } = raw;
    saveFeedSnapshot(rest, Date.now() - 31 * 60 * 1000);
    window.history.replaceState(null, "", "/jobs?resume=1");
    h.calls = [];
    await visit();
    expect(h.calls[0]?.page).toBe(1);
    expect(scrollTo).not.toHaveBeenCalledWith(0, 4000);
  }, 20000);
  it("saves the offset the reader left at, not the one at mount and not the one after the router scrolls", async () => {
    // Live, 20 Dec: the save ran at unmount, by which time the router had already put the window back at the top, so the
    // snapshot carried 0 and the list came back at the top. A cell that never moves scrollY between mount and tap cannot
    // see that, so this one moves it twice: the reader scrolls to 2600, then the router resets to 0 before unmount.
    const setScroll = (v: number) => Object.defineProperty(window, "scrollY", { configurable: true, value: v });
    await visit();
    setScroll(2600);
    await act(async () => { fireEvent.click(screen.getAllByRole("heading", { level: 2, name: "Fixture Analyst 3" })[0]); });
    await flush();

    const saved = JSON.parse(sessionStorage.getItem("cm_feed_back_v1") || "{}");
    expect(saved.s).toBe(2600); // the reader's offset, not the 4000 the page mounted with

    setScroll(0); // the router puts the window back at the top before the page unmounts
    cleanup();
    window.history.replaceState(null, "", "/jobs?resume=1");
    h.calls = [];
    await visit();
    expect(scrollTo).toHaveBeenCalledWith(0, 2600);
  }, 20000);

});
