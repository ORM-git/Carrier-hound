// @vitest-environment jsdom
// /jobs feed on the real page (FIXTURE transport + IntersectionObserver): page 1 renders first, pages 2-3
// warm in the background, and reading past a rendered page of cards refills the next three pages inside a
// bounded look-ahead window. Browser-like observer geometry and re-ranked appends: jobsFeedGeometry.test.tsx. Covers order, dedupe, continuation, failure/Retry and stale-response isolation.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import {
  deferred,
  fixtureJob,
  flush,
  h,
  installBrowserStandIns,
  io,
  page,
  range,
  resetHarness,
} from "./jobsHarness";

vi.mock("@/lib/jobs/service", async () => (await import("./jobsHarness")).jobsServiceMock());
vi.mock("@/lib/auth/session", async () => (await import("./jobsHarness")).sessionMock());
vi.mock("@/lib/billing/subscription", async () => (await import("./jobsHarness")).billingMock());
vi.mock("@/lib/tracker/storage", async () => (await import("./jobsHarness")).trackerMock());
vi.mock("@/lib/resume/storage", async () => (await import("./jobsHarness")).resumeStorageMock());
vi.mock("next/navigation", async () => (await import("./jobsHarness")).navigationMock());

import JobsPage from "@/app/jobs/page";

const jobs = (ids: number[]) => ids.map((i) => fixtureJob(i));
const cards = () => document.querySelectorAll("[data-job-id]").length;
const idle = () => waitFor(() => expect(screen.queryByText("Loading Positions...")).toBeNull(), { timeout: 10000 });
/** Delivers an IntersectionObserver entry for the matching observed elements, as a real scroll does. */
function fire(match: (el: HTMLElement) => boolean) {
  for (const inst of io.instances) {
    if (inst.disconnected) continue;
    const els = inst.els.filter((el) => match(el as HTMLElement));
    if (els.length) inst.cb(els.map((target) => ({ isIntersecting: true, target }) as unknown as IntersectionObserverEntry), {} as IntersectionObserver);
  }
}

vi.setConfig({ testTimeout: 90000 });
beforeAll(() => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co",
    NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon-fake",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    NEXT_PUBLIC_BILLING_ENABLED: "true",
    __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
  });
  installBrowserStandIns();
});
beforeEach(() => { resetHarness(); localStorage.clear(); sessionStorage.clear(); });
afterEach(() => { cleanup(); window.history.replaceState(null, "", "/jobs"); });

// Owner, 15 Dec, measured live on a signed-in Free walk: 205 unique cards, then nothing - repeated scroll to the
// bottom, gradual scrolling and eight jiggle rounds produced zero further requests, while the server still answered the
// last cursor with rows. The bar is his own: the list does not end. So while the server keeps saying there is more, the
// feed must keep growing, however long the reader keeps asking.
describe("a feed with more rows than one page cannot stop growing", () => {
  it("keeps fetching for every gesture at the tail while the server reports more", async () => {
    // A fresh server-issued cursor on every page, as the route returns: the walk has to continue by cursor, not by
    // asking for the next page number.
    h.transport = async ({ page: p }: any) => ({ ...page(jobs(range((p - 1) * 25 + 1, p * 25)), true), nextCursor: `c${p}` });
    window.history.replaceState(null, "", "/jobs");
    render(<JobsPage />);
    await flush();
    await idle();

    const growth: Array<{ requests: number; cards: number }> = [{ requests: h.calls.length, cards: cards() }];
    for (let round = 0; round < 8; round++) {
      await act(async () => {
        window.dispatchEvent(new WheelEvent("wheel", { deltaY: 100 }));
        fire((el) => el.dataset.testid === "jobs-load-more-sentinel");
      });
      await flush(20);
      growth.push({ requests: h.calls.length, cards: cards() });
    }

    // Every gesture bought requests, and the list is longer at the end than at the start of the walk.
    for (let i = 1; i < growth.length; i++) expect(growth[i].requests, `round ${i}`).toBeGreaterThan(growth[i - 1].requests);
    expect(growth[growth.length - 1].cards).toBeGreaterThan(growth[0].cards);
    expect(growth[growth.length - 1].cards).toBeGreaterThan(100);
    // And it never restarted: every request after the first carried a cursor.
    const cursorless = h.calls.slice(1).filter((c: any) => !c.cursor);
    expect(cursorless).toHaveLength(0);
  });

  // Owner, 15 Dec, measured live at 1280x720: the walk stopped at 205 cards and no Load More control ever rendered on
  // desktop, because the button only existed for an error or a paused chain. A stopped chain now always has a control.
  it("offers the same Load More control on desktop when the chain is idle and the feed can still load", async () => {
    h.desktop = true; // 1280x720, the width the live walk stopped at
    h.transport = async ({ page: p }: any) => ({ ...page(jobs(range((p - 1) * 25 + 1, p * 25)), true), nextCursor: `c${p}` });
    window.history.replaceState(null, "", "/jobs");
    render(<JobsPage />);
    await flush();
    await idle();

    const button = screen.getByRole("button", { name: "Load More Positions" });
    const before = h.calls.length;
    fireEvent.click(button);
    await flush(20);
    await idle();
    expect(h.calls.length).toBeGreaterThan(before);
    expect(cards()).toBeGreaterThan(25);
  });
});

// Owner, 16 Dec, captured live on build 41f6237d: the last response the client received was page 12 - HTTP 200, 25
// rows, hasNextPage TRUE, nextCursor present, not degraded - and its rows were all already on screen, so the page
// rendered nothing. After that, nine scroll-to-bottom gestures and a press of Load More issued no request at all, and
// the control unmounted. The server was honest throughout: a replay of the cursor chain returned rows and hasNextPage
// true on every page, 300 rows over twelve pages. So a page that adds nothing may pause the AUTOMATIC loading - that is
// the anti-spin rule and it is right - but it must not take away the reader's own way to ask.
describe("a page that renders nothing does not take the way forward with it", () => {
  // A GUARD, and labelled one because it does not bind the fix: the press here comes after the duplicate page has
  // been answered, and every answer writes the ref from its response, so the ref is already true when it fires. The
  // case after it constructs the window where the ref is false and the control is still offered, and that is the one
  // that goes red without the fix.
  it("after a duplicate-only page, the reader's own press still asks and new rows arrive", async () => {
    let n = 0;
    // Every page repeats page 1 until the reader asks for themselves - the live shape: the server keeps saying there is
    // more, hands a cursor every time, and the rows it sends are the ones already on screen.
    let serveFresh = false;
    h.transport = async () => {
      n += 1;
      const dup = { ...page(jobs(range(1, 25)), true), nextCursor: `c${n}` };
      if (!serveFresh) return dup;
      return { ...page(jobs(range(100 + n * 25, 124 + n * 25)), true), nextCursor: `c${n}` };
    };
    window.history.replaceState(null, "", "/jobs");
    render(<JobsPage />);
    await flush();
    await idle();
    const firstCards = cards();
    expect(firstCards).toBeGreaterThan(0);

    // One gesture spends the duplicate page.
    await act(async () => {
      window.dispatchEvent(new WheelEvent("wheel", { deltaY: 100 }));
      fire((el) => el.dataset.testid === "jobs-load-more-sentinel");
    });
    await flush(20);
    const afterDuplicate = h.calls.length;
    expect(afterDuplicate).toBeGreaterThanOrEqual(2);
    // The pages added nothing: that is the state the walk was in, and the automatic path is allowed to pause on it.
    expect(cards()).toBe(firstCards);

    // The reader presses the control. This is their own ask, and it must reach the server even though the automatic
    // path has paused on a page that rendered nothing.
    serveFresh = true;
    const control = screen.getByRole("button", { name: /Load More|Retry/i });
    await act(async () => { fireEvent.click(control); });
    await flush(20);
    expect(h.calls.length, "the reader's press must still reach the server").toBeGreaterThan(afterDuplicate);
    expect(cards()).toBeGreaterThan(firstCards);
  }, 60000);

  // The window the fix is about, and the one the case above does NOT reach: the control is OFFERED off the state
  // (tailCanAsk reads hasNextPage) while the chain GATES off a ref that the page-1 attempt clears at its start
  // (page.tsx:1904) and only writes back when its answer lands. Press inside that window and the control is on
  // screen, enabled, idle - and, without the fix, produces no request at all. That is the live shape: the press
  // went nowhere and the reader was left looking at a button that did nothing.
  //
  // This case binds the fix: remove `if (tailCanAsk) hasNextPageRef.current = true;` and it fails at the assertion
  // after the press, because the ref is false, the cursor was cleared with it, and loadAhead's loop never runs.
  it("a press while a page-1 attempt is in flight still asks, because the control is drawn from state and the gate reads a cleared ref", async () => {
    h.user = { id: "fx-user", email: "fixture@example.invalid" };
    h.prefs = { updatedAt: "2026-01-01T00:00:00.000Z" } as any;
    const held = deferred<any>();
    let pageOneCalls = 0;
    h.transport = async ({ page: p, cursor }: any) => {
      if (!cursor) {
        pageOneCalls += 1;
        // The first page-1 answer, then the re-attempt for the query already on screen: held open, so the press
        // happens inside the window the fix is about.
        if (pageOneCalls === 2) return held.promise;
        return { ...page(jobs(range(1, 25)), true), nextCursor: "c1" };
      }
      return { ...page(jobs(range(100 + p * 25, 124 + p * 25)), true), nextCursor: `c${p}` };
    };
    window.history.replaceState(null, "", "/jobs");
    render(<JobsPage />);
    await waitFor(() => expect(pageOneCalls).toBe(1));
    await flush();
    await idle();
    const firstCards = cards();
    expect(firstCards).toBeGreaterThan(0);

    // A late preferences version re-keys the feed: the page-1 attempt starts, clears the ref and the cursors, and
    // keeps the rows on screen - so the control is still drawn while the gate has nothing to read.
    const callsBeforeReattempt = h.calls.length;
    h.prefs = { updatedAt: "2026-01-02T00:00:00.000Z" } as any;
    await act(async () => {
      window.dispatchEvent(new Event("careermonke_preferences_updated"));
    });
    await waitFor(() => expect(pageOneCalls).toBe(2));
    await flush();
    expect(cards(), "rows in hand are still the answer").toBe(firstCards);

    const control = screen.getByRole("button", { name: /Load More|Retry/i });
    const beforePress = h.calls.length;
    await act(async () => { fireEvent.click(control); });
    await flush(20);
    expect(h.calls.length, "a press on an offered control must ask, even mid re-attempt").toBeGreaterThan(beforePress);
    expect(cards(), "and its rows must render").toBeGreaterThan(firstCards);

    // The held answer lands afterwards. It replaces the list with its own page, so the thing to assert is not the
    // count of cards but that the feed is still a feed: the control is offered again and asking again still asks.
    await act(async () => { held.resolve({ ...page(jobs(range(1, 25)), true), nextCursor: "c9" }); });
    await flush(20);
    await idle();
    expect(h.calls.length).toBeGreaterThan(callsBeforeReattempt);
    const controlAfter = screen.getByRole("button", { name: /Load More|Retry/i });
    const beforeSecondPress = h.calls.length;
    await act(async () => { fireEvent.click(controlAfter); });
    await flush(20);
    expect(h.calls.length, "the chain keeps asking after the re-attempt lands").toBeGreaterThan(beforeSecondPress);
  }, 60000);
});

// Owner, 17 Dec, via main, from the live walk on build 32a3acfe: the feed ended honestly at 417 cards - hasNextPage
// false, no cursor - and the tail still showed "Load More Positions". Pressing it issued nothing, which is
// correct and still wrong: a control offering a way forward that does not exist is the same lie as a page promising
// more with no cursor, in a different place.
describe("a list that has honestly ended", () => {
  it("does not offer Load More when the answer served rows and said there is no next page", async () => {
    let call = 0;
    h.transport = async () => {
      call += 1;
      if (call === 1) return { ...page(jobs(range(1, 25)), true), nextCursor: "c1" };
      // The end as the route says it: rows in hand, no next page, no cursor.
      return { ...page(jobs(range(26, 35)), false), nextCursor: null };
    };
    window.history.replaceState(null, "", "/jobs");
    render(<JobsPage />);
    await flush();
    await idle();
    await act(async () => {
      window.dispatchEvent(new WheelEvent("wheel", { deltaY: 100 }));
      fire((el) => el.dataset.testid === "jobs-load-more-sentinel");
    });
    await flush(20);
    await idle();

    // The rows are there and the list is longer than page one: this is an end, not an empty feed.
    expect(cards()).toBeGreaterThan(25);
    expect(screen.queryByRole("button", { name: /Load More/i })).toBeNull();
  }, 60000);
});


// Owner, 17 Dec, via main: the server's half of "a page that served nothing hands back no cursor" is only
// actionable because the client keeps the last cursor that produced rows and restores it before the next ask
// (page.tsx: `if (!cursorRef.current && lastGoodCursorRef.current)`, with every server-issued cursor stored as
// last-good). If that restore ever goes away, a rows-free answer that still promises more becomes the 16 Dec bug
// again - a promise with nothing to ask with - and the route tests would not notice, because the route is behaving
// correctly. This pins the client half.
describe("a rows-free answer that still promises more", () => {
  it("asks again with the last cursor that produced rows, not with none and not from page one", async () => {
    const sent: Array<string | undefined> = [];
    let call = 0;
    h.transport = async ({ cursor }: any) => {
      call += 1;
      sent.push(cursor);
      if (call === 1) return { ...page(jobs(range(1, 25)), true), nextCursor: "c1" };
      // A read that served nothing and handed no cursor: the page's own cursor is cleared, and the client has to fall
      // back on the last cursor that produced rows rather than restarting from page one.
      return { jobs: [], totalCount: null, hasNextPage: false, nextCursor: null };
    };
    window.history.replaceState(null, "", "/jobs");
    render(<JobsPage />);
    await flush();
    await idle();
    expect(cards()).toBeGreaterThan(0);

    // One gesture spends the rows-free page; the page now holds no cursor of its own.
    await act(async () => {
      window.dispatchEvent(new WheelEvent("wheel", { deltaY: 100 }));
      fire((el) => el.dataset.testid === "jobs-load-more-sentinel");
    });
    await flush(20);
    await idle();
    expect(sent.length).toBeGreaterThanOrEqual(2);

    // The reader asks again. The ask has to carry the cursor that produced rows.
    const control = screen.getByRole("button", { name: /Load More|Retry/i });
    await act(async () => { fireEvent.click(control); });
    await flush(20);
    await idle();

    expect(sent[sent.length - 1], "the next ask must reuse the last cursor that produced rows").toBe("c1");
  }, 60000);
});

// Owner, 17 Dec, via main, from the instrumented walk on build 32a3acfe: at the bottom of the document, 417 cards,
// sentinel 559px inside a 720px viewport, zero requests in flight, five real PageDown presses produced nothing - and
// then one press of the button produced two requests immediately. Nothing was loading, so nothing was queued: the
// effect that registers the wheel, key and touch listeners was returning early on autoLoadPaused, so the anti-spin
// pause that stops the AUTOMATIC refill also stopped the reader's keys from being heard.
//
// The automatic path may pause. The reader's own ask may not.
describe("a paused automatic path", () => {
  it("still honours the reader's own key gesture", async () => {
    let n = 0;
    let serveFresh = false;
    h.transport = async () => {
      n += 1;
      if (!serveFresh) return { ...page(jobs(range(1, 25)), true), nextCursor: `c${n}` };
      return { ...page(jobs(range(200 + n * 25, 224 + n * 25)), true), nextCursor: `c${n}` };
    };
    window.history.replaceState(null, "", "/jobs");
    render(<JobsPage />);
    await flush();
    await idle();
    const firstCards = cards();
    expect(firstCards).toBeGreaterThan(0);

    // One gesture spends a page that renders nothing new, which is what pauses the automatic path.
    await act(async () => {
      window.dispatchEvent(new WheelEvent("wheel", { deltaY: 100 }));
      fire((el) => el.dataset.testid === "jobs-load-more-sentinel");
    });
    await flush(20);
    await idle();
    expect(cards(), "the duplicate page rendered nothing").toBe(firstCards);

    // The reader presses a key. The automatic path is paused; the reader is not.
    serveFresh = true;
    const before = h.calls.length;
    await act(async () => { fireEvent.keyDown(window, { key: "PageDown" }); });
    // The gesture path arms the tail and then reads the sentinel's rect on the next animation frame, so the test has
    // to let a frame pass: flush() only drains microtasks, and a key press that is never given a frame looks exactly
    // like a key press that was ignored - which is the bug this test exists for, so it must not be able to fake it.
    await act(async () => { await new Promise((r) => setTimeout(r, 60)); });
    await flush(20);
    await idle();

    expect(h.calls.length, "a key gesture must still reach the server while the automatic path is paused").toBeGreaterThan(before);
    expect(cards()).toBeGreaterThan(firstCards);
  }, 60000);
});

// Row 48, the reader path the wheel-only arming left uncovered. A scrollbar drag emits scroll events and no wheel, key
// or touch, so the jump credit was never armed and the list could stop at the tail while the server still had rows -
// the measured shape is five cards, ten gestures, Load More still offering more and no notice saying why. The drag is
// the case this pins: a scroll with the button held asks for the next page, with no wheel in the cell at all.
describe("a reader who drags the scrollbar asks for the next page too", () => {
  it("arms the tail on a scroll with the pointer held, with no wheel and no observer entry", async () => {
    h.transport = async ({ page: p }: any) => ({ ...page(jobs(range((p - 1) * 25 + 1, p * 25)), true), nextCursor: `c${p}` });
    window.history.replaceState(null, "", "/jobs");
    render(<JobsPage />);
    await flush();
    await idle();
    const before = h.calls.length;
    await act(async () => {
      // A press, then the scroll events a drag emits. No wheel, no key, no touch, and no IntersectionObserver entry:
      // the drag alone has to be enough, because for this reader it is the only input there is.
      window.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
      window.dispatchEvent(new Event("scroll"));
    });
    // The arm schedules its decision on a frame, so the cell has to let a real one run rather than only drain microtasks.
    await act(async () => { await new Promise((r) => setTimeout(r, 60)); });
    await flush(20);
    expect(h.calls.length, "a drag at the tail is a reader asking for more").toBeGreaterThan(before);
  });
});
