// @vitest-environment jsdom
// Owner, 19 Dec 2026: a signed-in reader who has paid nothing and has not finished onboarding asked for /jobs on his PC
// and sat in a circle - the gate sent him to /start, /start sent a Jobs destination straight back, and neither page
// rendered a screen for him. His correction: let that reader in and show them five open cards of their category.
//
// The gate now serves the page and marks the arrival with a short-lived cookie, and this file pins the page half: the
// mark turns into the demo's own window - the same mode, the same read route, five cards open from the top and the rest
// masked - and a reader without the mark is untouched.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { fixtureJob, flush, h, installBrowserStandIns, resetHarness } from "./jobsHarness";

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

const realFetch = globalThis.fetch;
let calls: Array<{ url: string; body: string }> = [];

const demoRow = (id: string) => ({
  ...fixtureJob(1),
  id,
  title: `Demo Role ${id}`,
  company: `Demo Co ${id}`,
});

/** The demo's own two reads answer; every other endpoint answers empty. */
const stubDemoRoutes = () => {
  calls = [];
  globalThis.fetch = vi.fn(async (input: any, init: any = {}) => {
    const url = String(input);
    calls.push({ url, body: typeof init?.body === "string" ? init.body : "" });
    if (url.includes("/api/jobs/demo/session")) {
      return new Response(JSON.stringify({ token: "tok-demo", ids: ["d-1", "d-2"] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (url.includes("/api/jobs/demo?")) {
      return new Response(JSON.stringify({ jobs: [demoRow("d-1"), demoRow("d-2")] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(JSON.stringify({}), { status: 200, headers: { "content-type": "application/json" } });
  }) as any;
};

const setCookie = (name: string, value: string) => {
  document.cookie = `${name}=${value}; path=/`;
};

const clearCookies = () => {
  for (const name of ["cm_demo_window", "cm_demo_category"]) {
    document.cookie = `${name}=; path=/; max-age=0`;
  }
};

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  localStorage.clear();
  clearCookies();
  window.history.replaceState(null, "", "/jobs");
  h.user = { id: "fx-free", email: "free@example.invalid" };
  h.isPro = false;
});
afterEach(() => {
  cleanup();
  globalThis.fetch = realFetch;
  clearCookies();
});

describe("a reader the gate served with a category already picked", () => {
  it("opens the demo window for their category instead of the ordinary feed", async () => {
    setCookie("cm_demo_window", "1");
    setCookie("cm_demo_category", "engineering");
    stubDemoRoutes();
    render(<JobsPage />);
    await flush();

    // The page is in the demo's own mode, over the demo's own read route.
    await waitFor(() => expect(document.querySelector('[data-demo="1"]')).toBeTruthy());
    const sessionCall = calls.find((c) => c.url.includes("/api/jobs/demo/session"));
    expect(sessionCall, "the demo session was never minted").toBeTruthy();
    // The category travels: it is the reader's pick, not a default invented on the way.
    expect(sessionCall!.body).toContain("engineering");
    // And the rows come from the demo read, never from the feed routes.
    expect(calls.some((c) => c.url.includes("/api/jobs/demo?"))).toBe(true);
    expect(calls.some((c) => c.url.includes("/api/jobs/search"))).toBe(false);
    expect(calls.some((c) => c.url.includes("/api/jobs/recommended"))).toBe(false);
  });

  it("a taxonomy pick in the URL is not overridden by the demo's default category", async () => {
    // 25 Dec 2026, from a signed-in Free reader's own screenshot: the URL named only jobFunctionCategory=healthcare,
    // and the page added category=engineering from the demo default (no cm_demo_category cookie, so
    // demoCategoryOrDefault returns "engineering"). The feed request then carried both, so the pick was intersected
    // with a filter the reader never set and "Engineering & Software" appeared in the bar as a chip nobody clicked.
    setCookie("cm_demo_window", "1");
    stubDemoRoutes();
    window.history.replaceState(null, "", "/jobs?jobFunctionCategory=Healthcare");
    render(<JobsPage />);
    await flush();

    await waitFor(() => expect(document.querySelector('[data-demo="1"]')).toBeTruthy());
    // The demo window still opens on its own default: that is the owner's 19 Dec call and this change leaves it alone.
    const sessionCall = calls.find((c) => c.url.includes("/api/jobs/demo/session"));
    expect(sessionCall!.body).toContain("engineering");
    // What it may not do is become a filter on the reader's own feed.
    expect(window.location.search).not.toContain("category=engineering");
    const feedCalls = calls.filter((c) => c.url.includes("/api/jobs/recommended") || c.url.includes("/api/jobs/search"));
    expect(feedCalls.every((c) => !/[?&]category=engineering/.test(c.url))).toBe(true);
  });

  it("drops the arrival mark once it has read it", async () => {
    setCookie("cm_demo_window", "1");
    setCookie("cm_demo_category", "engineering");
    stubDemoRoutes();
    render(<JobsPage />);
    await flush();

    await waitFor(() => expect(document.cookie).not.toContain("cm_demo_window=1"));
    // The pick itself stays: it is the reader's answer, not the arrival.
    expect(document.cookie).toContain("cm_demo_category=engineering");
  });

  it("gives a reader who has already finished the tour the one-open state, not the five-open window", async () => {
    // Owner, 19 Dec 2026 (via main): the same reader, the same abandoned payment, the same state whichever way they
    // come back. This reader pressed Done (so the funnel's browser marker is set) and is arriving on /jobs.
    localStorage.setItem("cm.demo.tourDone.v1", "1");
    setCookie("cm_demo_window", "1");
    setCookie("cm_demo_category", "engineering");
    stubDemoRoutes();
    render(<JobsPage />);
    await flush();

    await waitFor(() => expect(calls.some((c) => c.url.includes("/api/jobs/demo?"))).toBe(true));
    // The single-id read is the one-open return state, and it is the last demo read. A tour list read can go out once
    // before the session lands, because the downgrade cannot run until it knows who is asking.
    await waitFor(() => {
      const reads = calls.filter((c) => c.url.includes("/api/jobs/demo?"));
      expect(reads[reads.length - 1].url).toContain("id=");
    });
  });

  it("the tour's open row does not sit above a category the reader picked", async () => {
    // 25 Dec 2026, from the live Free session on build 503651c1: the first card on BOTH ?jobFunctionCategory=Product and
    // ?jobFunctionCategory=Healthcare was the same semiconductor role (K2 Space, "Senior Serdes Characterization &
    // Post-Silicon Validation Engineer"), and that row was in NEITHER feed response - the route's own first rows were a
    // Product job and a Healthcare job. It is the tour's open card, prepended to every list whatever the reader picked.
    // The row is not mis-tagged and nothing is mis-classified; the promotion simply outranked the pick.
    localStorage.setItem("cm.demo.tourDone.v1", "1");
    setCookie("cm_demo_window", "1");
    setCookie("cm_demo_category", "engineering");
    stubDemoRoutes();
    h.transport = async () => ({
      jobs: [{ ...fixtureJob(2), id: "live-1", title: "Live Product Manager" } as any],
      totalCount: 1,
      hasNextPage: false,
      nextCursor: null,
    });
    window.history.replaceState(null, "", "/jobs?jobFunctionCategory=Product");
    render(<JobsPage />);
    await flush();

    await waitFor(() => expect(document.body.textContent).toContain("Live Product Manager"));
    const text = document.body.textContent || "";
    const live = text.indexOf("Live Product Manager");
    const tour = text.indexOf("Demo Role d-1");
    expect(live, "the reader's own list is on screen").toBeGreaterThanOrEqual(0);
    // Either the tour's card is gone from a filtered list, or it is below the reader's own rows - never above them.
    if (tour >= 0) expect(tour, "the tour's open card outranks the reader's pick").toBeGreaterThan(live);
  });

  it("lets a returning Free reader continue past 60 live Mumbai jobs", { timeout: 20000 }, async () => {
    setCookie("cm_demo_window", "1");
    setCookie("cm_demo_category", "engineering");
    localStorage.setItem("cm.demo.tourDone.v1", "1");
    window.history.replaceState(null, "", "/jobs?location=Mumbai");
    stubDemoRoutes();
    h.transport = async ({ page = 1 }) => ({
      jobs: Array.from({ length: page === 4 ? 1 : 20 }, (_, i) =>
        fixtureJob((page - 1) * 20 + i + 1, { location: "Mumbai, India" })),
      totalCount: 61,
      hasNextPage: page < 4,
      nextCursor: page < 4 ? `after-${page}` : null,
    });
    render(<JobsPage />);
    await flush();

    await waitFor(() => expect(document.body.textContent).toContain("Fixture Analyst 60"));
    expect(h.calls.some(c => c.page === 4)).toBe(false);
    const more = screen.queryByText("Load More Positions");
    expect(more).toBeTruthy();
    fireEvent.click(more!);
    await waitFor(() => expect(document.body.textContent).toContain("Fixture Analyst 61"));
    expect(h.calls).toContainEqual(expect.objectContaining({ page: 4, cursor: "after-3", location: "Mumbai" }));
    expect(screen.queryByText("Load More Positions")).toBeNull();
  });

  // The half that keeps the test above honest: without the gate's mark, a signed-in unpaid reader is exactly where they
  // were - the ordinary feed, no demo window, no demo reads.
  it("leaves a reader without the mark on the ordinary feed", async () => {
    setCookie("cm_demo_category", "engineering");
    stubDemoRoutes();
    render(<JobsPage />);
    await flush();

    await waitFor(() => expect(calls.length).toBeGreaterThan(0));
    expect(document.querySelector('[data-demo="1"]')).toBeNull();
    expect(calls.some((c) => c.url.includes("/api/jobs/demo"))).toBe(false);
  });
});
