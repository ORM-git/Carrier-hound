// @vitest-environment jsdom
// Owner, 14 Dec: the guest demo funnel around the five follow-up steps - the category step, the twelve unlocked rows
// during the tour, the one-open state after the pricing return, and the ship-dark fallback when the demo routes 404.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { fixtureJob, installBrowserStandIns, page, resetHarness, h } from "./jobsHarness";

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

describe("the demo's category step", () => {
  it("asks for a category and nothing else before the tour starts", async () => {
    render(<JobsPage />);

    expect(await screen.findByTestId("demo-category-step")).toBeTruthy();
    const rows = await screen.findAllByTestId("demo-category-option");
    expect(rows.map((row) => row.getAttribute("data-category"))).toEqual(["engineering", "marketing"]);
    // Nothing has been minted yet: the demo session starts when a category is chosen.
    expect(demoCalls()).toHaveLength(0);
  });

  it("opens the tour on the chosen category, with the ten rows the session minted", async () => {
    render(<JobsPage />);
    const rows = await screen.findAllByTestId("demo-category-option");
    fireEvent.click(rows[0]);

    await waitFor(() => expect(demoCalls().some((call) => call.url.startsWith("/api/jobs/demo/session"))).toBe(true));
    const session = demoCalls().find((call) => call.url.startsWith("/api/jobs/demo/session"))!;
    expect(session.init?.method).toBe("POST");
    // The value minted is the value the session route queries: the catalog id as the feed's own filter takes it.
    // Normalising it here is what made the first click on the top category dead-end at sign-up (owner, 14 Dec).
    expect(JSON.parse(String(session.init?.body))).toEqual({ category: "engineering" });

    // The tour's rows are the demo's own, not the guest feed's. A card prints its title twice at phone width, so the
    // count is not the assertion - its presence is.
    expect((await screen.findAllByText("Demo Role 1")).length).toBeGreaterThan(0);
    expect(screen.queryByTestId("demo-category-step")).toBeNull();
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

    const rows = await screen.findAllByTestId("demo-category-option");
    fireEvent.click(rows[0]);

    await waitFor(() => {
      expect(h.router.push).toHaveBeenCalledWith("/signup?next=%2Fjobs");
    });
  });
});

describe("when the demo cannot show that category", () => {
  it("returns to step 1 with a line instead of bouncing to sign-up", async () => {
    // The session route answers 404 no_demo_jobs for a category with nothing active behind it. That is not the flag
    // being off, so it must not look like it: no sign-up push, and the guest can pick again.
    globalThis.fetch = (async (input: any) => {
      const url = typeof input === "string" ? input : String(input?.url ?? input);
      if (url.startsWith("/api/jobs/categories")) {
        return jsonResponse({ categories: [{ id: "engineering", label: "Engineering", count: 10 }] });
      }
      if (url.startsWith("/api/jobs/demo/session")) return jsonResponse({ error: "no_demo_jobs" }, false, 404);
      return jsonResponse({}, false, 404);
    }) as typeof fetch;

    render(<JobsPage />);
    const rows = await screen.findAllByTestId("demo-category-option");
    fireEvent.click(rows[0]);

    expect(await screen.findByTestId("demo-category-notice")).toBeTruthy();
    expect(h.router.push).not.toHaveBeenCalledWith("/signup?next=%2Fjobs");
    expect(screen.getByTestId("demo-category-step")).toBeTruthy();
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
    const rows = await screen.findAllByTestId("demo-category-option");
    fireEvent.click(rows[0]);

    const notice = await screen.findByTestId("demo-category-notice");
    expect(notice.textContent).toContain("about 10 minutes");
    expect(h.router.push).not.toHaveBeenCalledWith("/signup?next=%2Fjobs");
    expect(screen.getByTestId("demo-category-step")).toBeTruthy();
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
        return jsonResponse({ token: "demo-token", ids: TWELVE.map((job) => job.id) });
      }
      if (url.startsWith("/api/jobs/demo?")) {
        return jsonResponse({ error: "rate_limited", retryAfter: 120 }, false, 429);
      }
      return jsonResponse({}, false, 404);
    }) as typeof fetch;

    render(<JobsPage />);
    const rows = await screen.findAllByTestId("demo-category-option");
    fireEvent.click(rows[0]);

    const notice = await screen.findByTestId("demo-category-notice");
    expect(notice.textContent).toContain("about 2 minutes");
    expect(h.router.push).not.toHaveBeenCalledWith("/signup?next=%2Fjobs");
    expect(screen.getByTestId("demo-category-step")).toBeTruthy();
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
