// @vitest-environment jsdom
// Owner, 19 Dec 2026, on the guest demo: three cards, then the way on to the rest is sign-up. Main, live on a467bcb5:
// a guest who took the tour, clicked OK (which lands on /signup) and came back to /demo?category=engineering got 74
// masked cards and no sign-in line, because a return visit was sent to the post-pricing state - the signed-in shape,
// one open row on top of the whole masked feed. The cap is the owner's rule for a guest at every point, so it is pinned
// here from the return path rather than from the tour.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { fixtureJob, flush, h, installBrowserStandIns, page, resetHarness } from "./jobsHarness";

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

const GUEST_CARDS = [1, 2, 3].map((n) =>
  fixtureJob(n, { id: `guest-${n}`, title: `Guest Demo Role ${n}`, company: "Verified Employer", category: "engineering" })
);

// The masked feed a guest would get if the cap were not applied: these are the rows that must NOT be rendered.
const MASKED_FEED = Array.from({ length: 20 }, (_, i) =>
  fixtureJob(100 + i, { id: `feed-${i}`, title: `Masked Feed Role ${i}`, company: "Verified Employer", category: "engineering", comp_masked: true } as any)
);

function jsonResponse(payload: unknown, ok = true, status = 200) {
  return { ok, status, json: async () => payload } as unknown as Response;
}

beforeAll(installBrowserStandIns);

beforeEach(() => {
  resetHarness();
  h.user = null; // a guest
  window.localStorage.clear();
  window.history.replaceState({}, "", "/demo?category=engineering");
  // The tour has already been taken in this browser: this is the return visit.
  window.localStorage.setItem("cm.demo.tourDone.v1", "1");
  h.transport = async () => page(MASKED_FEED as any, false, MASKED_FEED.length);
  globalThis.fetch = (async (input: any) => {
    const url = typeof input === "string" ? input : String(input?.url ?? input);
    if (url.startsWith("/api/jobs/categories")) {
      return jsonResponse({ categories: [{ id: "engineering", label: "Engineering", count: 4200 }] });
    }
    if (url.startsWith("/api/jobs/demo/session")) return jsonResponse({ token: "demo-token", ids: GUEST_CARDS.map((j) => j.id) });
    if (url.startsWith("/api/jobs/demo?")) return jsonResponse({ jobs: GUEST_CARDS });
    return jsonResponse({}, false, 404);
  }) as typeof fetch;
});

afterEach(cleanup);

describe("a guest is capped at three cards after the tour, not only during it", () => {
  it("renders the demo's three cards and not the masked feed", async () => {
    render(<JobsPage />);
    await flush();
    await flush();

    const cards = screen.getAllByTestId("job-card");
    expect(cards.length).toBe(3);
    expect(screen.queryByText(/Masked Feed Role/)).toBeNull();
  });

  it("keeps the sign-in line under the cards, because it is the way on from the cap", async () => {
    render(<JobsPage />);
    await flush();
    await flush();

    expect(screen.getByTestId("demo-guest-signin-line")).toBeInTheDocument();
    expect(screen.getByText("Sign in for more jobs and your score.")).toBeInTheDocument();
  });

  it("does not reopen the tour for a guest who has already taken it", async () => {
    render(<JobsPage />);
    await flush();
    await flush();

    // The tour's first step heading, not any part of the feed.
    expect(screen.queryByText(/compatibility score/i)).toBeNull();
  });
});
