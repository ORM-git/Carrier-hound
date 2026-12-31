// @vitest-environment jsdom
// #4369, 31 Dec 2026. /demo is the jobs page at another address and its feed effect had no demo guard, so every demo
// load issued page 1 plus two prefetched pages of /api/jobs/recommended - three unfiltered corpus-wide pool reads - for
// a screen that renders none of them: the category chooser is full screen and the tour renders the demo's own rows.
// Live evidence: both of the day's feed errors were that request on the demo's category step (17.7s and 32.7s), and the
// failure painted "Couldn't load jobs" on the demo itself.
//
// These cells pin the request, not the screen: the feed's transport is the thing that must not be called.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, waitFor } from "@testing-library/react";
import { flush, h, installBrowserStandIns, resetHarness } from "./jobsHarness";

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

function jsonResponse(payload: unknown, ok = true, status = 200) {
  return { ok, status, json: async () => payload } as unknown as Response;
}

beforeAll(installBrowserStandIns);

beforeEach(() => {
  resetHarness();
  h.user = null;
  h.desktop = true;
  window.localStorage.clear();
  // A feed that answers: a cell must not pass because a read failed, only because no read was made.
  h.transport = async () => ({ jobs: [], totalCount: 0, hasNextPage: false, nextCursor: null });
  globalThis.fetch = (async (input: any) => {
    const url = typeof input === "string" ? input : String(input?.url ?? input);
    if (url.startsWith("/api/jobs/categories")) return jsonResponse({ categories: [{ id: "sales", label: "Sales", count: 900 }] });
    if (url.startsWith("/api/jobs/demo/session")) return jsonResponse({ token: "demo-token", ids: [] });
    if (url.startsWith("/api/jobs/demo?")) return jsonResponse({ jobs: [], corpus: true });
    return jsonResponse({}, false, 404);
  }) as typeof fetch;
});

afterEach(cleanup);

/** Let the page's effects run: the guard's whole point is that nothing is issued, so this waits for silence. */
const settle = async () => {
  await flush();
  await flush();
};

describe("#4369 the demo does not run the feed it never renders", () => {
  // The control (31 Dec 2026). The first version of this file passed with no guard at all, because the page's feed
  // effect never ran in this harness - so a green here meant nothing. This cell makes the harness prove it can run the
  // feed before any cell below is allowed to say the demo does not.
  it("control: the ordinary /jobs page does issue a feed read", async () => {
    window.history.replaceState({}, "", "/jobs");
    render(<JobsPage />);
    await settle();
    expect(h.calls.length, "the harness never ran the feed, so the demo cells below prove nothing").toBeGreaterThan(0);
  });

  it("issues no feed read on the category step", async () => {
    window.history.replaceState({}, "", "/demo?phase=category&next=%2Fjobs");
    render(<JobsPage />);
    await settle();
    expect(h.calls, `the demo's category step issued ${h.calls.length} feed read(s)`).toHaveLength(0);
  });

  it("issues no feed read on the tour step", async () => {
    window.history.replaceState({}, "", "/demo?category=sales&next=%2Fjobs");
    render(<JobsPage />);
    await settle();
    expect(h.calls, `the demo's tour step issued ${h.calls.length} feed read(s)`).toHaveLength(0);
  });

  it("still issues page 1 on the post-pricing step, which renders over the list", async () => {
    window.history.replaceState({}, "", "/demo?phase=post_pricing&category=sales&next=%2Fjobs");
    render(<JobsPage />);
    await waitFor(() => expect(h.calls.length).toBeGreaterThan(0));
  });
});
