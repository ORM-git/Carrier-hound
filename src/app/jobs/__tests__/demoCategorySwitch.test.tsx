// @vitest-environment jsdom
// Row 147 (main, 20 Dec 2026): a guest on /demo?category=engineering, one Load more to 33 cards, then the category
// control - the chip and the URL moved to finance and all 33 engineering cards stayed exactly where they were. Nothing
// was fetched: `demoCategory` only ever came from the arrival and from the category step's picker, so the read hook's
// own `category` dependency never changed, and the whole engineering sample stayed on screen under "MORE JOBS OUTSIDE
// FINANCE & ACCOUNTING". A reload of that same address gave finance rows, which is the defect in one line: the address
// said finance and the page did not.
//
// Every cell below is asserted on the page a reader sees AND on the requests it makes, because the two failure shapes
// are different: a page that moves its chip without moving its rows, and a page that moves its rows without asking the
// server for them.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { fixtureJob, flush, h, installBrowserStandIns, resetHarness } from "./jobsHarness";

vi.mock("@/lib/jobs/service", async () => (await import("./jobsHarness")).jobsServiceMock());
vi.mock("@/lib/auth/session", async () => (await import("./jobsHarness")).sessionMock());
vi.mock("@/lib/billing/subscription", async () => (await import("./jobsHarness")).billingMock());
vi.mock("@/lib/tracker/storage", async () => (await import("./jobsHarness")).trackerMock());
vi.mock("@/lib/resume/storage", async () => (await import("./jobsHarness")).resumeStorageMock());
vi.mock("next/navigation", async () => (await import("./jobsHarness")).navigationMock());
vi.mock("@/lib/analytics/funnel", async () => (await import("./jobsHarness")).funnelMock());
vi.mock("@/lib/supabase/client", async () => (await import("./jobsHarness")).supabaseClientMock());
vi.mock("react-toastify", () => ({
  toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn() }),
}));

import JobsPage from "@/app/jobs/page";

const ROWS: Record<string, ReturnType<typeof fixtureJob>[]> = {
  engineering: [
    fixtureJob(1, { id: "eng-1", title: "Engineering Role One", category: "engineering" }),
    fixtureJob(2, { id: "eng-2", title: "Engineering Role Two", category: "engineering" }),
    fixtureJob(3, { id: "eng-3", title: "Engineering Role Three", category: "engineering" }),
  ],
  finance: [
    fixtureJob(4, { id: "fin-1", title: "Finance Role One", category: "finance" }),
    fixtureJob(5, { id: "fin-2", title: "Finance Role Two", category: "finance" }),
    fixtureJob(6, { id: "fin-3", title: "Finance Role Three", category: "finance" }),
  ],
};

const SUGGESTIONS = [
  { name: "Finance & Accounting", category: "finance" },
  { name: "Engineering & Software", category: "engineering" },
];

let sessionBodies: Array<Record<string, unknown>> = [];
let feedTokens: string[] = [];

function jsonResponse(payload: unknown, ok = true, status = 200) {
  return { ok, status, json: async () => payload } as unknown as Response;
}

function installFetch() {
  sessionBodies = [];
  feedTokens = [];
  globalThis.fetch = (async (input: unknown, init?: { body?: unknown }) => {
    const url =
      typeof input === "string" ? input : String((input as { url?: string })?.url ?? input);
    if (url.startsWith("/api/jobs/suggested-searches"))
      return jsonResponse({ suggestions: SUGGESTIONS });
    if (url.startsWith("/api/jobs/demo/session")) {
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      sessionBodies.push(body);
      const key = typeof body.category === "string" ? body.category : "";
      return jsonResponse({
        token: `tok-${key || "default"}`,
        ids: (ROWS[key] ?? []).map((row) => row.id),
      });
    }
    if (url.startsWith("/api/jobs/demo?")) {
      const token = decodeURIComponent((url.match(/token=([^&]+)/) ?? [])[1] ?? "");
      feedTokens.push(token);
      return jsonResponse({ jobs: ROWS[token.replace("tok-", "")] ?? [] });
    }
    if (url.startsWith("/api/jobs/categories")) {
      return jsonResponse({
        categories: [{ id: "engineering", label: "Engineering", count: 4200 }],
      });
    }
    return jsonResponse({}, false, 404);
  }) as unknown as typeof fetch;
}

async function mount(url: string) {
  window.history.replaceState(null, "", url);
  render(<JobsPage />);
  await act(async () => {
    await flush();
  });
  await act(async () => {
    await flush();
  });
}

const lastUrl = () => `${window.location.pathname}${window.location.search}`;
/** The ids the page is showing, in order. A card's own title appears more than once in the tree, so the cards are the
 * thing to read, not a text query. */
const cardIds = () =>
  screen.getAllByTestId("job-card").map((card) => card.getAttribute("data-job-id"));
const pick = async (name: string) => {
  fireEvent.click(screen.getByRole("button", { name }));
  await act(async () => {
    await flush();
  });
};

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  localStorage.clear();
  sessionStorage.clear();
  installFetch();
  h.router.replace.mockImplementation((u: string) => window.history.replaceState(null, "", u));
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/jobs");
});

describe("a category pick on the page is the demo's category too", () => {
  it("re-mints the demo's session for the new category and shows that category's rows", async () => {
    await mount("/demo?category=engineering");
    // The arrival's own mint, and the rows it named.
    expect(sessionBodies[0]).toEqual({ category: "engineering" });
    expect(cardIds()).toEqual(["eng-1", "eng-2", "eng-3"]);

    await pick("Finance & Accounting");

    // The mint, not just the paint: a chip that moves without a new session is the bug.
    expect(sessionBodies.at(-1)).toEqual({ category: "finance" });
    expect(feedTokens.at(-1)).toBe("tok-finance");
    expect(cardIds()).toEqual(["fin-1", "fin-2", "fin-3"]);
  });

  it("leaves the URL, the chip and the rows saying the same thing, with no outside-category divider", async () => {
    await mount("/demo?category=engineering");
    await pick("Finance & Accounting");

    expect(lastUrl()).toContain("category=finance");
    expect(
      screen.getByRole("button", { name: "Job category filter: Finance & Accounting" })
    ).toBeTruthy();
    expect(cardIds()).toEqual(["fin-1", "fin-2", "fin-3"]);
    // The divider is for a list that is partly outside the pick. With every row in the picked category there is
    // nothing to divide, and drawing it would say the whole list is a fallback.
    expect(screen.queryByText(/More jobs outside/i)).toBeNull();
  });

  it("a list that really is outside the pick still gets the divider", async () => {
    // The other half of the divider cell: the fix must not delete the divider, only stop it standing over rows that
    // match. Here the server answers a finance pick with engineering rows - the mismatch the divider exists for - and
    // it has to say so.
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (input: unknown, init?: { body?: unknown }) => {
      const url =
        typeof input === "string" ? input : String((input as { url?: string })?.url ?? input);
      if (url.startsWith("/api/jobs/demo/session")) {
        sessionBodies.push(init?.body ? JSON.parse(String(init.body)) : {});
        return jsonResponse({ token: "tok-mismatch", ids: ROWS.engineering.map((row) => row.id) });
      }
      if (url.startsWith("/api/jobs/demo?")) return jsonResponse({ jobs: ROWS.engineering });
      return (realFetch as (a: unknown, b?: unknown) => Promise<Response>)(input, init);
    }) as unknown as typeof fetch;

    await mount("/demo?category=finance");
    expect(screen.getByText(/More jobs outside Finance & Accounting/i)).toBeTruthy();
    expect(cardIds()).toEqual(["eng-1", "eng-2", "eng-3"]);
  });

  it("does not walk a fresh sample after the tour has ended", async () => {
    // The pricing return is one open row and the feed, not a category list. A pick there must not mint another sample:
    // that would hand a returning guest a second walk of the demo, which is what the return state exists to end.
    await mount("/demo?category=engineering&phase=post_pricing");
    expect(sessionBodies).toHaveLength(1);

    await pick("Finance & Accounting");

    expect(sessionBodies).toHaveLength(1);
    expect(cardIds()).toEqual(["eng-1"]);
  });

  it("a cold load of the same address lands on the same category", async () => {
    // Reload parity: the fix must make the switch match what a fresh load already did, not invent a third answer.
    await mount("/demo?category=finance");
    expect(sessionBodies[0]).toEqual({ category: "finance" });
    expect(cardIds()).toEqual(["fin-1", "fin-2", "fin-3"]);
  });

  it("switching away and back does not stack two categories' cards or repeat a row", async () => {
    await mount("/demo?category=engineering");
    await pick("Finance & Accounting");
    await pick("Engineering & Software");

    expect(sessionBodies).toEqual([
      { category: "engineering" },
      { category: "finance" },
      { category: "engineering" },
    ]);
    expect(cardIds()).toEqual(["eng-1", "eng-2", "eng-3"]);
  });

  it("clearing the category is a pick too: the demo asks for the route's own sample", async () => {
    // "All" is not a category, and leaving the old rows under an All chip is the same lie in reverse. The request goes
    // out with no category and the route picks its own sample.
    await mount("/demo?category=finance");
    fireEvent.click(screen.getByLabelText("Remove category filter finance"));
    await act(async () => {
      await flush();
    });
    expect(sessionBodies.at(-1)).toEqual({});
  });
});
