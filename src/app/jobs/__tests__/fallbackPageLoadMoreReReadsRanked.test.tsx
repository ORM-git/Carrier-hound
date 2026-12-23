// @vitest-environment jsdom
// 23 Dec 2026, main's call, from the live walk: a signed-in Free reader with a resume sat on a deadline-fallback page
// (the ranked read ran past its deadline, so the route served the newest rows corpus-wide) and "Load More Positions"
// did nothing - 25 cards, no loading label, no error, no end-of-list, at 1s and at 14s.
//
// The page already refuses to adopt a fallback answer's cursor as the reader's anchor (the `if (!servedFallbackRows)
// cursorRef.current = ...` rule on the page-1 apply), because a fallback never walked the ranked list and its cursor is
// the position that walk was already at. The click path adopted it anyway through `lastGoodCursorRef`, which is set for
// every answer that carries a cursor, so Load More continued the ranked walk from a recency anchor. These cells pin the
// agreement: on a fallback page the tail's way forward is the ranked read from the top, and it is never a cursor
// continuation. Removing the `if (fallbackRows)` branch in handleLoadMore fails the first cell (it asks page 2 with the
// fallback's cursor instead of page 1).
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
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

const FALLBACK_CURSOR = "t1|fallback-anchor|row-25||sig";
const ROWS = Array.from({ length: 25 }, (_, i) =>
  fixtureJob(200 + i, { id: `fallback-${i}`, title: `Fallback Role ${i}`, company: "Verified Employer", matchScore: 50 } as any),
);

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

function fallbackFirstPage() {
  return {
    ...page(ROWS, true, 500, FALLBACK_CURSOR),
    // isDegraded is what the page reads to decide `servedFallbackRows`; the harness transport bypasses the service's
    // own header-to-flag mapping, so a fixture that only set degradedReason would exercise the healthy path.
    isDegraded: true,
    widerSet: true,
    degradedReason: "deadline-fallback" as const,
  };
}

describe("Load More on a deadline-fallback page", () => {
  it("asks the ranked walk from the top instead of continuing from the fallback's cursor", async () => {
    h.candidateProfile = async () => ({ confirmedAt: "2026-12-01T00:00:00.000Z" });
    let call = 0;
    h.transport = async () => {
      call++;
      // Page 1 is the fallback; the re-read (also page 1, no cursor) is a healthy ranked answer.
      if (call === 1) return fallbackFirstPage();
      return page(ROWS.slice(0, 5), false, 5, null);
    };

    render(<JobsPage />);
    await flush();
    await screen.findByTestId("feed-degraded-deadline");

    const button = await waitFor(() => {
      const el = Array.from(document.querySelectorAll("button")).find((b) =>
        /Load More Positions|Retry/.test(b.textContent || ""),
      );
      if (!el) throw new Error("tail control not on screen");
      return el as HTMLButtonElement;
    });
    h.calls.length = 0;
    fireEvent.click(button);
    await flush();

    expect(h.calls.length).toBeGreaterThan(0);
    const first = h.calls[0] as any;
    // The red cell: the ranked walk from the top. Before the fix this was page 2 carrying FALLBACK_CURSOR.
    expect(first.page).toBe(1);
    expect(first.cursor ?? null).toBeNull();
    // And no request may continue from the fallback's anchor, whatever order they arrive in.
    expect(h.calls.every((c: any) => (c.cursor ?? null) !== FALLBACK_CURSOR)).toBe(true);
  });

  it("leaves an ordinary page's Load More exactly as it was: a cursor continuation, not a re-read", async () => {
    // The guard against over-correcting: a healthy page must still continue from its own cursor.
    h.candidateProfile = async () => ({ confirmedAt: "2026-12-01T00:00:00.000Z" });
    let call = 0;
    h.transport = async () => {
      call++;
      if (call === 1) return page(ROWS, true, 500, FALLBACK_CURSOR);
      return page(ROWS.slice(0, 3), false, 28, null);
    };

    render(<JobsPage />);
    await flush();

    const button = await waitFor(() => {
      const el = Array.from(document.querySelectorAll("button")).find((b) =>
        /Load More Positions|Retry/.test(b.textContent || ""),
      );
      if (!el) throw new Error("tail control not on screen");
      return el as HTMLButtonElement;
    });
    h.calls.length = 0;
    fireEvent.click(button);
    await flush();

    expect(h.calls.length).toBeGreaterThan(0);
    const first = h.calls[0] as any;
    // A healthy page continues: the click asks the next page with the cursor the feed holds. The exact page number is
    // the prefetcher's business (it runs ahead of the reader), so the assertion is the shape, not the arithmetic.
    expect(first.page).toBeGreaterThan(1);
    expect(typeof first.cursor).toBe("string");
    expect((first.cursor || "").length).toBeGreaterThan(0);
    expect(h.calls.every((c: any) => c.page !== 1), "a healthy page never re-reads page 1 from the tail").toBe(true);
  });
});
