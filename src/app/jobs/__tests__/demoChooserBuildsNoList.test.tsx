// @vitest-environment jsdom
// Main, 19 Dec, from the demo lane on build a308d0ca: the category chooser is a full-screen overlay, and behind it the
// page still built the whole masked feed - 75 cards on the demo's first screen. Nothing leaked (they are masked) and
// nothing was broken, but it is work nobody sees, on the screen a phone user meets first, and a list visible at the
// overlay's edges. The chooser is the whole screen, so nothing behind it should be built.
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

const FEED = Array.from({ length: 20 }, (_, i) =>
  fixtureJob(100 + i, { id: `feed-${i}`, title: `Masked Feed Role ${i}`, company: "Verified Employer", category: "engineering", comp_masked: true } as any)
);

function jsonResponse(payload: unknown, ok = true, status = 200) {
  return { ok, status, json: async () => payload } as unknown as Response;
}

beforeAll(installBrowserStandIns);

beforeEach(() => {
  resetHarness();
  h.user = null;
  window.localStorage.clear();
  // The demo's first screen: no category answered yet, so the chooser is up.
  window.history.replaceState({}, "", "/demo");
  h.transport = async () => page(FEED as any, false, FEED.length);
  globalThis.fetch = (async (input: any) => {
    const url = typeof input === "string" ? input : String(input?.url ?? input);
    if (url.startsWith("/api/jobs/categories")) {
      return jsonResponse({ categories: [{ id: "engineering", label: "Engineering", count: 4200 }] });
    }
    if (url.startsWith("/api/jobs/demo/session")) return jsonResponse({ token: "demo-token", ids: ["guest-1"] });
    if (url.startsWith("/api/jobs/demo?")) return jsonResponse({ jobs: [] });
    return jsonResponse({}, false, 404);
  }) as typeof fetch;
});

afterEach(cleanup);

describe("the demo's first screen builds no list", () => {
  it("renders the chooser and not one card behind it", async () => {
    render(<JobsPage />);
    // The chooser is up: this is the screen the reader is looking at.
    await waitFor(() => expect(screen.getByTestId("demo-category-step")).toBeTruthy());
    // And nothing was built behind it. The feed answered with 20 masked rows; not one of them is in the document.
    // Give the feed the time it would take to render behind the overlay, so "no cards" means none were built rather
    // than none had arrived yet.
    await new Promise((r) => setTimeout(r, 600));
    expect(screen.queryAllByTestId("job-card")).toHaveLength(0);
    expect(screen.queryByText("Masked Feed Role 0")).toBeNull();
  });
});
