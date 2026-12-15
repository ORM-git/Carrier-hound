// @vitest-environment jsdom
// /jobs feed on the real page (FIXTURE transport + IntersectionObserver): page 1 renders first, pages 2-3
// warm in the background, and reading past a rendered page of cards refills the next three pages inside a
// bounded look-ahead window. Browser-like observer geometry and re-ranked appends: jobsFeedGeometry.test.tsx. Covers order, dedupe, continuation, failure/Retry and stale-response isolation.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { GetJobsResult } from "@/lib/jobs/service";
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

    const button = screen.getByRole("button", { name: "Load More Verified Positions" });
    const before = h.calls.length;
    fireEvent.click(button);
    await flush(20);
    await idle();
    expect(h.calls.length).toBeGreaterThan(before);
    expect(cards()).toBeGreaterThan(25);
  });
});
