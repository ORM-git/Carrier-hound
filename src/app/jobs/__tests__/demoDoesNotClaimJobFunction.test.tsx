// @vitest-environment jsdom
// 27 Dec 2026, live: https://careermonke.com/demo?jobFunctionCategory=Healthcare selected the Healthcare chip, rewrote
// the address back to /demo, and served the same 30 ids as the unfiltered demo. The two are not interchangeable: the
// legacy ?category=healthcare really does tour the healthcare bucket, and the job-function vocabulary cannot.
//
// Why it cannot: a guest is deliberately outside the job-function taxonomy - the anon path reads public.jobs_public,
// which does not carry the job_function columns, so the guest feed keeps the category filter it has and nothing else
// (src/lib/jobs/jobFunctionFilterV3.ts:10). The demo's list is a fixed sample minted per legacy category
// (useDemoFeed.ts:300 posts `{ category }`). So the pick was never a filter here; the page was stating something
// untrue about the list in front of it, which is worse than a link that does nothing.
//
// The cells therefore assert the ABSENCE of a claim, not the presence of a default: a page that kept painting
// "Healthcare" while touring engineering would pass any cell that only checked the ids stayed put.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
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

const ROWS: Record<string, ReturnType<typeof fixtureJob>[]> = {
  engineering: [
    fixtureJob(1, { id: "eng-1", title: "Engineering One", category: "engineering" }),
    fixtureJob(2, { id: "eng-2", title: "Engineering Two", category: "engineering" }),
  ],
  healthcare: [fixtureJob(3, { id: "hc-1", title: "Healthcare One", category: "healthcare" })],
};

let sessionBodies: Array<Record<string, unknown>> = [];
const json = (payload: unknown, ok = true, status = 200) =>
  ({ ok, status, json: async () => payload } as unknown as Response);

function installFetch() {
  sessionBodies = [];
  globalThis.fetch = (async (input: unknown, init?: { body?: unknown }) => {
    const url = typeof input === "string" ? input : String((input as { url?: string })?.url ?? input);
    if (url.startsWith("/api/jobs/suggested-searches")) return json({ suggestions: [] });
    if (url.startsWith("/api/jobs/demo/session")) {
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      sessionBodies.push(body);
      // The route's own rule: an absent category tours the default bucket. Mirrored here so "the pick did not reach
      // the mint" and "the mint carried the pick" cannot be confused.
      const key = typeof body.category === "string" ? body.category : "engineering";
      return json({ token: `tok-${key}`, ids: (ROWS[key] ?? []).map((row) => row.id) });
    }
    if (url.startsWith("/api/jobs/demo?")) {
      const token = decodeURIComponent((url.match(/token=([^&]+)/) ?? [])[1] ?? "");
      return json({ jobs: ROWS[token.replace("tok-", "")] ?? [] });
    }
    if (url.startsWith("/api/jobs/categories")) return json({ categories: [] });
    return json({}, false, 404);
  }) as unknown as typeof fetch;
}

const address = () => `${window.location.pathname}${window.location.search}`;
const cardIds = () => screen.getAllByTestId("job-card").map((card) => card.getAttribute("data-job-id"));

async function mount(url: string) {
  window.history.replaceState(null, "", url);
  render(<JobsPage />);
  for (let i = 0; i < 6; i++) {
    await act(async () => {
      await flush();
    });
  }
}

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
  document.cookie = "cm_demo_category=; path=/; expires=Thu, 01 Jan 1970 00:00:00 GMT";
  window.history.replaceState(null, "", "/jobs");
});

describe("a guest demo does not claim a job-function filter it cannot apply", () => {
  it("shows no job-function selection for /demo?jobFunctionCategory=Healthcare and strips the param", async () => {
    // The live arrival this was measured on: a browser that has been through the demo before, so the gate's category
    // cookie exists. That is what makes the demo tour at all - without a category the arrival opens the chooser.
    document.cookie = "cm_demo_category=engineering; path=/";
    await mount("/demo?jobFunctionCategory=Healthcare");

    // The claim: no chip, and nothing in the bar naming the pick as applied.
    expect(screen.queryByLabelText(/remove job function filter/i)).toBeNull();
    expect(screen.queryByLabelText(/job function.*Healthcare/i)).toBeNull();

    // The address no longer publishes a filter that was never applied.
    expect(address()).toBe("/demo");

    // The pick never reached the demo's own machinery either: this arrival asks the guest to choose a category, which
    // is the demo's real picker, and no mint went out carrying "Healthcare".
    expect(screen.getByText("Pick a category")).toBeTruthy();
    expect(JSON.stringify(sessionBodies)).not.toContain("Healthcare");
  });

  it("still lets the legacy category link pick the bucket, because that filter is real on the demo", async () => {
    await mount("/demo?category=healthcare");
    expect(sessionBodies[0]).toEqual({ category: "healthcare" });
    expect(cardIds()).toEqual(["hc-1"]);
  });

  it("leaves a signed-in /jobs load alone: the job-function link still restores there", async () => {
    h.user = { id: "pro-user", email: "fixture@example.invalid" };
    h.isPro = true;
    h.transport = async () => ({ jobs: ROWS.engineering, nextCursor: null, hasMore: false, total: 2 } as never);
    await mount("/jobs?jobFunctionCategory=Healthcare");
    expect(screen.getByLabelText("Remove job function filter Healthcare")).toBeTruthy();
    expect(address()).toContain("jobFunctionCategory=Healthcare");
  });
});
