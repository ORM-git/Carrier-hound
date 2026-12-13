// @vitest-environment jsdom
// Owner, 13 Dec, with a screenshot: "scroll niche jaa hi nhi rha he" - the feed will not scroll. His page-1 answer was
// degraded (the cards in it carry the "Broader match" chip), and the loader could not continue from a degraded answer:
// the warm-up skipped degraded pages, the continuation threw a degraded page away as a failure, and a response that
// added no rows paused auto-load for good. His bar is the list must never end, so each of those three is pinned here.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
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
  h.user = { id: "fx-pro", email: "pro@example.invalid" };
  h.isPro = true;
});
afterEach(() => cleanup());

const ids = (n: number, from = 1) => Array.from({ length: n }, (_, k) => fixtureJob(from + k));

describe("the feed never stops on a degraded answer", () => {
  it("warms the next pages even when page 1 came back degraded", async () => {
    const asked: number[] = [];
    h.transport = async (opts: any) => {
      const p = Number(opts?.page ?? 1);
      asked.push(p);
      if (p === 1) return { ...page(ids(25), true, 100), isDegraded: true, widerSet: true };
      return page(ids(25, 26 + (p - 2) * 25), true, 100);
    };
    render(<JobsPage />);
    await flush();

    await waitFor(() => expect(asked).toContain(2), { timeout: 4000 });
    // Revert-first: restore `!res.isDegraded` in the warm-up condition and this assertion fails - only page 1 is asked.
  });

  it("applies a degraded continuation instead of showing the error state", async () => {
    h.transport = async (opts: any) => {
      const p = Number(opts?.page ?? 1);
      if (p === 1) return page(ids(25), true, 100);
      // The continuation is degraded too, exactly as a reader whose pool times out sees it.
      return { ...page(ids(25, 101 + (p - 2) * 25), true, 100), isDegraded: true, widerSet: true };
    };
    render(<JobsPage />);
    await flush();

    // The next page's rows reach the screen, and the failure block never appears.
    await waitFor(() => expect(document.querySelectorAll("[data-job-id]").length).toBeGreaterThan(25), { timeout: 6000 });
    expect(document.body.textContent).not.toContain("Couldn't load jobs");
    expect(screen.queryByTestId("search-degraded-state")).toBeNull();
    // Revert-first: restore `if (res.isDegraded || res.error) throw` and the loader stops at 25 cards with Retry.
  });

  it("retries a response that added no rows instead of pausing for good", async () => {
    h.transport = async (opts: any) => {
      const p = Number(opts?.page ?? 1);
      if (p === 1) return page(ids(25), true, 100);
      // Page 2 repeats rows already on screen: no growth, but the server still says there is more.
      if (p === 2) return page(ids(25), true, 100);
      return page(ids(25, 201 + (p - 3) * 25), true, 100);
    };
    render(<JobsPage />);
    await flush();

    // The loader comes back for more after the empty-handed page and the list grows again.
    await waitFor(() => expect(document.querySelectorAll("[data-job-id]").length).toBeGreaterThan(25), { timeout: 8000 });
    // Revert-first: restore `const paused = stalled || (requested > 0 && !grew && hasNextPage)` and the list stays at 25.
  });
});
