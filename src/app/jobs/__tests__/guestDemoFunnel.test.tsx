// @vitest-environment jsdom
// Owner, 14 Dec, revised 15 Dec: the guest demo funnel around the five follow-up steps - no category step, the ten
// unlocked rows during the tour, the one-open state after the pricing return, and the ship-dark fallback when the demo
// routes 404.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { fixtureJob, flush, installBrowserStandIns, page, resetHarness, h } from "./jobsHarness";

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

const TEN = Array.from({ length: 10 }, (_, i) =>
  fixtureJob(i + 1, {
    id: `demo-${i + 1}`,
    title: `Demo Role ${i + 1}`,
    company: `Demo Company ${i + 1}`,
    category: "engineering",
  })
);

type FetchCall = { url: string; init?: RequestInit };
const fetchCalls: FetchCall[] = [];
/** 404 is what both demo routes answer while NEXT_PUBLIC_GUEST_DEMO_ENABLED is off. */
let demoRoutesLive = true;

function jsonResponse(payload: unknown, ok = true, status = 200) {
  return { ok, status, json: async () => payload } as unknown as Response;
}

function installFetch() {
  fetchCalls.length = 0;
  globalThis.fetch = (async (input: any, init?: RequestInit) => {
    const url = typeof input === "string" ? input : String(input?.url ?? input);
    fetchCalls.push({ url, init });
    if (url.startsWith("/api/jobs/categories")) {
      return jsonResponse({
        categories: [
          { id: "engineering", label: "Engineering", count: 4200 },
          { id: "marketing", label: "Marketing & Growth", count: 310 },
        ],
      });
    }
    if (url.startsWith("/api/jobs/demo/session")) {
      if (!demoRoutesLive) return jsonResponse({ error: "not_found" }, false, 404);
      return jsonResponse({ token: "demo-token", ids: TEN.map((job) => job.id) });
    }
    if (url.startsWith("/api/jobs/demo?")) {
      if (!demoRoutesLive) return jsonResponse({ error: "not_found" }, false, 404);
      const parsed = new URL(url, "https://x.test");
      const id = parsed.searchParams.get("id");
      if (id) {
        const one = TEN.find((job) => job.id === id);
        return one ? jsonResponse({ jobs: [one] }) : jsonResponse({ error: "not_found" }, false, 404);
      }
      return jsonResponse({ jobs: TEN });
    }
    return jsonResponse({}, false, 404);
  }) as typeof fetch;
}

const demoCalls = () => fetchCalls.filter((call) => call.url.includes("/api/jobs/demo"));

/**
 * Owner, 16 Dec 2026: "view job then select catagory then demo". A bare /demo now opens the chooser, so every test
 * that drives the tour picks a category first. The catalog the picker reads is served by the harness, so this is the
 * real control, not a shortcut around it.
 */
async function pickCategory(label = /Engineering/i) {
  const option = await screen.findByRole("option", { name: label });
  fireEvent.click(option);
  await flush();
}

beforeAll(() => {
  installBrowserStandIns();
});

beforeEach(() => {
  resetHarness();
  installFetch();
  demoRoutesLive = true;
  window.history.replaceState({}, "", "/demo");
});

afterEach(cleanup);

describe("the demo's entry", () => {
  it("opens on the category step and mints nothing until one is picked", async () => {
    render(<JobsPage />);

    // Owner, 16 Dec 2026: "view job then select catagory then demo" - the chooser is the demo's entry again. This
    // reverses his 15 Dec "View jobs ke baad catagory mat dikhaoo", which is what this test used to pin.
    expect(await screen.findByTestId("demo-category-step")).toBeTruthy();
    expect(await screen.findByRole("option", { name: /Engineering/i })).toBeTruthy();
    // Nothing has been minted for a screen that has nothing to show yet.
    expect(demoCalls()).toHaveLength(0);

    await pickCategory();

    await waitFor(() => expect(demoCalls().some((call) => call.url.startsWith("/api/jobs/demo/session"))).toBe(true));
    const session = demoCalls().find((call) => call.url.startsWith("/api/jobs/demo/session"))!;
    expect(session.init?.method).toBe("POST");
    // The route still picks the ten itself, so the request carries no ids - but it does carry the category the
    // reader just chose, which is what the pick is for.
    expect(JSON.parse(String(session.init?.body))).toEqual({ category: "engineering" });

    // The tour's rows are the demo's own, not the guest feed's. A card prints its title twice at phone width, so the
    // count is not the assertion - its presence is.
    expect((await screen.findAllByText("Demo Role 1")).length).toBeGreaterThan(0);
    expect(screen.queryByTestId("demo-category-step")).toBeNull();
  });

  it("still reaches the tour when the category catalog cannot be read", async () => {
    // The picker's list is a network read, and a failed read leaves it with nothing to click. The demo must not
    // become a blank screen because of it: the skip control opens the tour with no category, which is what the route
    // does when none is named.
    globalThis.fetch = (async (input: any, init?: RequestInit) => {
      const url = typeof input === "string" ? input : String(input?.url ?? input);
      fetchCalls.push({ url, init });
      if (url.startsWith("/api/jobs/categories")) return jsonResponse({ error: "unavailable" }, false, 503);
      if (url.startsWith("/api/jobs/demo/session")) {
        return jsonResponse({ token: "demo-token", ids: TEN.map((job) => job.id) });
      }
      if (url.startsWith("/api/jobs/demo?")) return jsonResponse({ jobs: TEN });
      return jsonResponse({}, false, 404);
    }) as typeof fetch;

    render(<JobsPage />);

    const skip = await screen.findByTestId("demo-category-skip");
    fireEvent.click(skip);
    await flush();
    expect((await screen.findAllByText("Demo Role 1")).length).toBeGreaterThan(0);
  });
});

describe("the controls around the tour", () => {
  // Owner, 16 Dec 2026, from a photo of his own screen: the tour popup opened over the first demo card and covered its
  // score. A guest coming from the landing gets the demo and its scores clean; the tour belongs to a reader who has
  // made a choice. So the guest path never opens it by itself, and this asserts the absence rather than a popup.
  it("does not auto-open the tour for a guest, so the cards and scores are unobstructed", async () => {
    render(<JobsPage />);
    await pickCategory();
    // The demo's own rows are on screen - the tour is absent, not the page.
    expect((await screen.findAllByText("Demo Role 1")).length).toBeGreaterThan(0);
    // The tour only mounts after its own anchor wait (up to 2500ms in JobsProductTour), so an absence check that runs
    // now passes even when the popup is about to appear - which is exactly how this case stayed green while the
    // guest popup was live on 16 Dec. Wait past that window, then assert on the tour's own dialog.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 3200));
    });
    expect(screen.queryByRole("dialog", { name: /Guided Product Tour/i })).toBeNull();
    expect(screen.queryByText(/QUICK TOUR/i)).toBeNull();
  });

  it("still opens the tour for a reader with a session, and Exit closes it without navigating", async () => {
    // Owner, 15 Dec: a control labelled Exit that navigates is not an exit. The post-pricing state belongs to the
    // funnel's own path (Done, or a tap on a card), not to this button. Kept for the case the tour still serves: a
    // signed-in reader, which is also the /start "View demo" entry.
    h.user = { id: "user-tour", email: "reader@example.com" } as never;
    render(<JobsPage />);
    await pickCategory();
    const exit = await screen.findByRole("button", { name: /^Exit$/i }, { timeout: 4000 });
    fireEvent.click(exit);
    await waitFor(() => expect(screen.queryByText(/QUICK TOUR/i)).toBeNull());
    expect(window.location.pathname).toBe("/demo");
    expect(window.location.search).not.toContain("post_pricing");
  });
});

describe("the state the pricing return leaves", () => {
  it("keeps one row open and the rest of the page on the masked guest feed", async () => {
    window.history.replaceState({}, "", "/demo?category=engineering&phase=post_pricing");
    h.transport = async () => page([fixtureJob(9, { id: "feed-9", title: "Masked Feed Role", category: "engineering" })], false);

    render(<JobsPage />);

    // Exactly one unmasked read, by id, and it is the top id the session named.
    await waitFor(() => {
      const reads = demoCalls().filter((call) => call.url.startsWith("/api/jobs/demo?"));
      expect(reads).toHaveLength(1);
      expect(reads[0].url).toContain("id=demo-1");
    });
    // The list read that would hand back all twelve is never made after the pricing return.
    expect(demoCalls().some((call) => !call.url.includes("id=") && call.url.startsWith("/api/jobs/demo?"))).toBe(false);

    expect((await screen.findAllByText("Demo Role 1")).length).toBeGreaterThan(0);
    expect((await screen.findAllByText("Masked Feed Role")).length).toBeGreaterThan(0);
    expect(screen.queryByTestId("demo-category-step")).toBeNull();
  });
});

describe("ship dark", () => {
  it("falls back to the sign-up path when the demo routes are off", async () => {
    demoRoutesLive = false;
    render(<JobsPage />);

    // The fallback lives on the tour's own failure path, so the reader has to be past the chooser for it to fire.
    await pickCategory();
    await waitFor(() => {
      expect(h.router.push).toHaveBeenCalledWith("/signup?next=%2Fjobs");
    });
  });
});

describe("when the demo has no rows", () => {
  it("stays on the demo with a line instead of bouncing to sign-up", async () => {
    // The session route answers 404 no_demo_jobs when nothing active is behind the demo. That is not the flag being
    // off, so it must not look like it: no sign-up push, and the guest can try again from the line.
    globalThis.fetch = (async (input: any) => {
      const url = typeof input === "string" ? input : String(input?.url ?? input);
      if (url.startsWith("/api/jobs/demo/session")) return jsonResponse({ error: "no_demo_jobs" }, false, 404);
      return jsonResponse({}, false, 404);
    }) as typeof fetch;

    render(<JobsPage />);
    // This override answers 404 to everything, including the category catalog, so the chooser's own no-dead-end
    // control is the way through - which is the path a real reader with a failed catalog read takes.
    fireEvent.click(await screen.findByTestId("demo-category-skip"));
    await flush();

    const notice = await screen.findByTestId("demo-feed-notice");
    expect(notice.textContent).toContain("No demo jobs to show just now");
    expect(h.router.push).not.toHaveBeenCalledWith("/signup?next=%2Fjobs");
    expect(screen.queryByTestId("demo-category-step")).toBeNull();
  });
});

describe("when the demo's budget refuses the pick", () => {
  it("a 429 on the mint keeps the guest on the demo with the real wait, never on /signup", async () => {
    // Live, 14 Dec: the guest budget refused a category pick and the owner read the result as "engineering is still
    // broken". A 429 is "come back in a moment", so it must stay on the demo and say how long the server said.
    globalThis.fetch = (async (input: any) => {
      const url = typeof input === "string" ? input : String(input?.url ?? input);
      if (url.startsWith("/api/jobs/categories")) {
        return jsonResponse({ categories: [{ id: "engineering", label: "Engineering", count: 10 }] });
      }
      if (url.startsWith("/api/jobs/demo/session")) {
        return jsonResponse({ error: "rate_limited", retryAfter: 589 }, false, 429);
      }
      return jsonResponse({}, false, 404);
    }) as typeof fetch;

    render(<JobsPage />);
    await pickCategory();

    const notice = await screen.findByTestId("demo-feed-notice");
    expect(notice.textContent).toContain("about 10 minutes");
    expect(h.router.push).not.toHaveBeenCalledWith("/signup?next=%2Fjobs");
    expect(screen.queryByTestId("demo-category-step")).toBeNull();
  });

  it("a 429 on the read is the same state, not an unavailable demo", async () => {
    // The budget is spent at the read now (DEMO_USED_SESSION_* in the read route), so this is the path that will fire
    // in practice: the mint succeeds, the rows are refused.
    globalThis.fetch = (async (input: any) => {
      const url = typeof input === "string" ? input : String(input?.url ?? input);
      if (url.startsWith("/api/jobs/categories")) {
        return jsonResponse({ categories: [{ id: "engineering", label: "Engineering", count: 10 }] });
      }
      if (url.startsWith("/api/jobs/demo/session")) {
        return jsonResponse({ token: "demo-token", ids: TEN.map((job) => job.id) });
      }
      if (url.startsWith("/api/jobs/demo?")) {
        return jsonResponse({ error: "rate_limited", retryAfter: 120 }, false, 429);
      }
      return jsonResponse({}, false, 404);
    }) as typeof fetch;

    render(<JobsPage />);
    await pickCategory();

    const notice = await screen.findByTestId("demo-feed-notice");
    expect(notice.textContent).toContain("about 2 minutes");
    expect(h.router.push).not.toHaveBeenCalledWith("/signup?next=%2Fjobs");
    expect(screen.queryByTestId("demo-category-step")).toBeNull();
  });
});

describe("the URL the pricing return lands on", () => {
  it("keeps its phase when the page's own filter sync rewrites the query string first", async () => {
    // The production race: the filter-sync effect runs on the first pass and deletes a category the page has not
    // restored yet, so a phase effect that re-read location.search afterwards lost both params and put the guest back
    // on step 1. The mock now applies the rewrite to the real URL, which is what the browser does.
    h.router.replace.mockImplementation((url: string) => {
      window.history.replaceState({}, "", url);
    });
    window.history.replaceState({}, "", "/demo?category=healthcare&phase=post_pricing");
    h.transport = async () => page([fixtureJob(9, { id: "feed-9", title: "Masked Feed Role", category: "healthcare" })], false);

    render(<JobsPage />);

    expect((await screen.findAllByText("Demo Role 1")).length).toBeGreaterThan(0);
    expect(screen.queryByTestId("demo-category-step")).toBeNull();
    expect((await screen.findAllByText("Masked Feed Role")).length).toBeGreaterThan(0);
  });
});
