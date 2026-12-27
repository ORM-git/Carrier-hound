// @vitest-environment jsdom
// Owner, 15 Dec, via main. The failure he named is not "the feed ended" but "the feed stopped growing and said
// nothing". Measured live at 1280x720: 135 unique cards, resuming to 205, then nothing - while the server still
// answered that walk's own cursor with 25 rows and hasNextPage true. So the bar is a rule, not a patch: the reader
// must always have a way to ask, and no single response may take it away while the last cursor the page holds still
// answers with rows.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { fixtureJob, flush, installBrowserStandIns, page, range, resetHarness, h } from "./jobsHarness";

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
const loadMore = () => screen.queryByRole("button", { name: /Load More Positions|Retry/ });

vi.setConfig({ testTimeout: 60000 });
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
afterEach(() => { cleanup(); vi.useRealTimers(); window.history.replaceState(null, "", "/jobs"); });

describe("the tail cannot be hidden silently while rows remain", () => {
  it("keeps a way forward when a continuation answers with no more rows but the cursor still has some", async () => {
    h.desktop = true; // 1280x720, where the live walk stopped
    // A stateful transport: page one has more, then the FIRST continuation lies (no rows, no next page) - the shape of
    // a truncated or degraded read - while re-asking the same cursor still answers with rows.
    const served = new Set<string>();
    h.transport = async ({ page: p, cursor }: any) => {
      if (!cursor) return { ...page(jobs(range(1, 25)), true), nextCursor: "c1" };
      if (!served.has("lied")) {
        served.add("lied");
        return { ...page([], false), nextCursor: null };
      }
      const from = p ? (p - 1) * 25 + 1 : 26;
      return { ...page(jobs(range(from, from + 24)), true), nextCursor: "c2" };
    };
    window.history.replaceState(null, "", "/jobs");
    render(<JobsPage />);
    await flush();
    await idle();

    // Drive the chain once so the lying continuation is consumed.
    await act(async () => { window.dispatchEvent(new WheelEvent("wheel", { deltaY: 100 })); });
    await flush(20);
    await idle();

    const control = loadMore();
    expect(control, "a stalled chain must still offer a way to ask for more").not.toBeNull();
    const before = h.calls.length;
    const beforeCards = cards();
    fireEvent.click(control!);
    await flush(20);
    await idle();
    expect(h.calls.length).toBeGreaterThan(before);
    expect(cards()).toBeGreaterThan(beforeCards);
  });

  it("gives the reader a way forward when a loader never settles", async () => {
    // The second way to the same silence: while "Loading Positions..." is on screen the tail control is suppressed, so
    // a loader that never settles hides the only way forward. It may hold the control back only for a bounded time.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    h.desktop = true;
    h.transport = async ({ cursor }: any) => {
      if (!cursor) return { ...page(jobs(range(1, 25)), true), nextCursor: "c1" };
      return new Promise(() => {}) as any; // never settles
    };
    window.history.replaceState(null, "", "/jobs");
    render(<JobsPage />);
    await flush(20);
    await act(async () => { window.dispatchEvent(new WheelEvent("wheel", { deltaY: 100 })); });
    await flush(10);
    await act(async () => { vi.advanceTimersByTime(9000); });
    await flush(10);
    expect(loadMore(), "a stuck loader must not hide the way forward forever").not.toBeNull();
  });
});

// Row 387, measured 24 Dec on build b79e28578c99: a filtered walk ended on a 200 with zero rows while hasNextPage was
// still true. The route is honest about it - degraded "tail-unavailable" and a retryRead naming the read that failed -
// but the page showed nothing at all, because the answer carried no rows for the service to raise its notice on. The
// reader's list just stopped. The fix is that the notice the page already has for a list that stopped short is the one
// that mounts here, with the sentence it already has: nothing new is written, and the negative below is the half that
// keeps the notice off every answer that was not degraded.
describe("a continuation whose read did not answer says so (row 387)", () => {
  const drive = async (continuation: any) => {
    h.desktop = true;
    h.transport = async ({ cursor }: any) => (cursor ? continuation : { ...page(jobs(range(1, 10)), true), nextCursor: "c1" });
    window.history.replaceState(null, "", "/jobs");
    render(<JobsPage />);
    await flush();
    await idle();
    await act(async () => { window.dispatchEvent(new WheelEvent("wheel", { deltaY: 100 })); });
    await flush(20);
    await idle();
  };

  it("mounts the existing short-list notice when the answer was a failed read with no rows", async () => {
    await drive({ ...page([], true), nextCursor: "c1", isDegraded: true, degradedReason: "tail-unavailable" } as any);
    expect(screen.queryByTestId("feed-degraded-short"), "a tail that did not answer is not a silent end").not.toBeNull();
    expect(screen.getByText(/stopped short of the jobs it should show/)).toBeTruthy();
  });

  it("mounts nothing when the same continuation was not degraded", async () => {
    await drive({ ...page([], true), nextCursor: "c1" } as any);
    expect(screen.queryByTestId("feed-degraded-short"), "a clean answer mounts no notice").toBeNull();
    expect(screen.queryByTestId("feed-degraded-wider")).toBeNull();
  });
});
