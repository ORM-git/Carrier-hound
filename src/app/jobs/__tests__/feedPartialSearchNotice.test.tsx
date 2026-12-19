// @vitest-environment jsdom
// 19 Dec: the search route has always told the client when it cut a page short - `partial: true` with
// `partialReason` in the body (route.ts:2448) and the same value on x-cm-partial. Nothing parsed either, so a reader
// whose page was truncated by the search's own budget or deadline got a short list that looked complete: the notice
// above it spoke only about a wider set, and this page is not wider, it is shorter.
//
// This test goes the whole way on purpose. A service test cannot prove a notice rendered, and a page test that stubs
// the service's return value cannot prove the route's field was read - it would pass with the parse deleted, which is
// exactly the inert change this replaces. So the real getLiveJobs runs against a stubbed fetch, and the assertion is
// on what the reader sees.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { flush, h, installBrowserStandIns, resetHarness } from "./jobsHarness";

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

// The real parse path, taken past the harness's transport stub: this is the code under test.
const realService = await vi.importActual<typeof import("@/lib/jobs/service")>("@/lib/jobs/service");

const wireRow = (id: string) => ({
  id,
  title: `Backend Engineer ${id}`,
  company: `Acme ${id}`,
  location: "Remote",
  category: "engineering",
  remote: true,
  country: "IN",
  type: "full-time",
  directSource: true,
  applyUrl: `https://acme.invalid/jobs/${id}`,
  description: "Build things.",
  skills: [],
  status: "active",
  is_active: true,
  posted_at: "2026-12-18T00:00:00.000Z",
});

const realFetch = globalThis.fetch;
let searchCalls: string[] = [];

/** The search route answers with this body; every other endpoint answers empty, so only the search page is in play. */
const stubSearch = (body: Record<string, unknown>, headers: Record<string, string> = {}) => {
  searchCalls = [];
  globalThis.fetch = vi.fn(async (input: any) => {
    const url = String(input);
    if (url.includes("/api/jobs/search")) {
      searchCalls.push(url);
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { "content-type": "application/json", ...headers },
      });
    }
    return new Response(JSON.stringify({}), { status: 200, headers: { "content-type": "application/json" } });
  }) as any;
};

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  localStorage.clear();
  // The search route serves the plain feed; the recommended route is the other path and is not under test here.
  window.history.replaceState(null, "", "/jobs?search=engineer&sort=newest");
  h.user = { id: "fx-pro", email: "pro@example.invalid" };
  h.isPro = true;
  // Through the real service, not the fixture transport.
  h.transport = (opts: any) => realService.getLiveJobs(opts);
});
afterEach(() => {
  cleanup();
  globalThis.fetch = realFetch;
});

describe("a search page the route cut short", () => {
  it("says the list stopped early, and renders the rows it did carry", async () => {
    stubSearch({
      jobs: [wireRow("cut-1"), wireRow("cut-2")],
      totalCount: 2,
      nextCursor: null,
      hasNextPage: false,
      partial: true,
      partialReason: "budget",
    });
    render(<JobsPage />);
    await flush();

    const marker = await screen.findByTestId("feed-degraded-partial");
    expect(marker.textContent).toMatch(/stopped early/i);
    // The container names the state it is in: "wider" belongs to the wider-set notice, and a selector that means both
    // cannot tell them apart.
    expect(screen.queryByTestId("feed-degraded-wider")).toBeNull();
    // Not the wider-set sentence: these rows are the reader's own answer, and a window sentence would be false too.
    expect(marker.textContent).not.toMatch(/wider than your filters/i);
    expect(screen.queryByTestId("feed-degraded-window")).toBeNull();
    // The rows are on screen, and the zero-row failure block is not.
    await waitFor(() => expect(document.querySelectorAll("[data-job-id]").length).toBe(2));
    expect(screen.queryByTestId("search-degraded-state")).toBeNull();
    expect(document.body.textContent).not.toContain("Couldn't load jobs");
    // It came from the search route's own answer.
    expect(searchCalls.length).toBeGreaterThan(0);
  });

  // The header is the route's other copy of the same fact, for the case where the body field does not survive the
  // trip. Either one alone has to raise the notice.
  it("reads the header when the body carries no reason field", async () => {
    stubSearch(
      { jobs: [wireRow("cut-3")], totalCount: 1, nextCursor: null, hasNextPage: false, partial: true },
      { "x-cm-partial": "deadline" },
    );
    render(<JobsPage />);
    await flush();

    const marker = await screen.findByTestId("feed-degraded-partial");
    expect(marker.textContent).toMatch(/stopped early/i);
    // The container names the state it is in: "wider" belongs to the wider-set notice, and a selector that means both
    // cannot tell them apart.
    expect(screen.queryByTestId("feed-degraded-wider")).toBeNull();
    await waitFor(() => expect(document.querySelectorAll("[data-job-id]").length).toBe(1));
  });

  // The half that keeps the two tests above honest: a complete answer raises no notice at all, so a change that
  // showed this line on every search page would fail here.
  it("shows no notice on a complete answer", async () => {
    stubSearch({ jobs: [wireRow("clean-1")], totalCount: 1, nextCursor: null, hasNextPage: false });
    render(<JobsPage />);
    await flush();

    await waitFor(() => expect(document.querySelectorAll("[data-job-id]").length).toBe(1));
    expect(screen.queryByTestId("feed-degraded-wider")).toBeNull();
    expect(document.body.textContent).not.toMatch(/stopped early/i);
  });

  // And a cut answer that carried nothing paints no notice over the empty list: the failure block owns that case, as
  // it does today. A line about rows that are not there would be noise on top of an honest "try again".
  it("paints no notice over a cut answer that carried no rows", async () => {
    stubSearch({ jobs: [], totalCount: 0, nextCursor: null, hasNextPage: false, partial: true, partialReason: "budget" });
    render(<JobsPage />);
    await flush();

    await waitFor(() => expect(searchCalls.length).toBeGreaterThan(0));
    expect(screen.queryByTestId("feed-degraded-wider")).toBeNull();
    expect(document.body.textContent).not.toMatch(/stopped early/i);
  });
});
