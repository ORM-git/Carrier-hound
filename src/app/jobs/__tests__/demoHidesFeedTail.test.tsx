// @vitest-environment jsdom
// Main, 19 Dec, from the live walk on 81668d3a: signed out on /demo?category=sales, "Load More Verified Positions" was
// the only control at the bottom, called /api/jobs/recommended, got 25 rows back and appended none of them - a dead
// button with a "Loading more jobs..." line that never resolved. The demo has its own tail and its own endpoint, so the
// feed's tail is hidden for the whole demo funnel and only the tail that works is shown.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { fixtureJob, h, installBrowserStandIns, page, resetHarness } from "./jobsHarness";

vi.mock("@/lib/jobs/service", async () => (await import("./jobsHarness")).jobsServiceMock());
vi.mock("@/lib/auth/session", async () => (await import("./jobsHarness")).sessionMock());
vi.mock("@/lib/billing/subscription", async () => (await import("./jobsHarness")).billingMock());
vi.mock("@/lib/tracker/storage", async () => (await import("./jobsHarness")).trackerMock());
vi.mock("@/lib/resume/storage", async () => (await import("./jobsHarness")).resumeStorageMock());
vi.mock("next/navigation", async () => (await import("./jobsHarness")).navigationMock());
vi.mock("@/lib/analytics/funnel", async () => (await import("./jobsHarness")).funnelMock());
vi.mock("@/lib/supabase/client", async () => (await import("./jobsHarness")).supabaseClientMock());
vi.mock("react-toastify", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }) }));

import JobsPage from "@/app/jobs/page";

const DEMO_ROWS = [1, 2, 3].map((n) =>
  fixtureJob(n, { id: `demo-${n}`, title: `Demo Role ${n}`, company: "Verified Employer", category: "sales" })
);
const FEED = Array.from({ length: 20 }, (_, i) =>
  fixtureJob(100 + i, { id: `feed-${i}`, title: `Feed Role ${i}`, company: "Verified Employer", category: "sales", comp_masked: true } as any)
);

function jsonResponse(payload: unknown, ok = true, status = 200) {
  return { ok, status, json: async () => payload } as unknown as Response;
}

beforeAll(installBrowserStandIns);

beforeEach(() => {
  resetHarness();
  h.user = null;
  window.localStorage.clear();
  window.history.replaceState({}, "", "/demo?category=sales");
  // The guest feed is available and could load more: that is what put the feed's tail on the page.
  // hasMore true and a total above the page, so the feed genuinely can load more: that is the state that put its tail
  // on the live page next to the demo's.
  h.transport = async () => page(FEED as any, true, 200);
  globalThis.fetch = (async (input: any) => {
    const url = typeof input === "string" ? input : String(input?.url ?? input);
    if (url.startsWith("/api/jobs/categories")) {
      return jsonResponse({ categories: [{ id: "sales", label: "Sales", count: 900 }] });
    }
    if (url.startsWith("/api/jobs/demo/session")) return jsonResponse({ token: "demo-token", ids: DEMO_ROWS.map((j) => j.id) });
    if (url.startsWith("/api/jobs/demo?")) return jsonResponse({ jobs: DEMO_ROWS, corpus: true });
    return jsonResponse({}, false, 404);
  }) as typeof fetch;
});

afterEach(cleanup);

describe("the demo's list has one tail, not two", () => {
  it("shows no feed Load More control while the demo owns the list", async () => {
    render(<JobsPage />);
    // The tour's cards are up, so the demo owns the list.
    await waitFor(() => expect(screen.getAllByText("Demo Role 1").length).toBeGreaterThan(0));
    // The feed's own tail - the button that called /api/jobs/recommended and appended nothing - is not rendered.
    expect(screen.queryByText(/load more verified positions/i)).toBeNull();
    expect(screen.queryByTestId("jobs-load-more-sentinel")).toBeNull();
  });
});
