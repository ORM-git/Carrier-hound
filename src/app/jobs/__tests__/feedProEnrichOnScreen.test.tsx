// @vitest-environment jsdom
// The pool select carries no company and no logo field, so a feed that went out before the billing answer landed has
// no logo source for any row, and #44 hides every one of them: the blank column with hasNextPage true. When the Pro
// answer arrives for rows already on screen, exactly those rows get enriched. This pins the two things that make that
// cheap enough to do at all: one small POST for the on-screen ids, and no second jobs_public read behind it.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { deferred, fixtureJob, flush, h, installBrowserStandIns, page, resetHarness } from "./jobsHarness";
vi.mock("@/lib/jobs/service", async () => (await import("./jobsHarness")).jobsServiceMock());
vi.mock("@/lib/auth/session", async () => (await import("./jobsHarness")).sessionMock());
vi.mock("@/lib/billing/subscription", async () => (await import("./jobsHarness")).billingMock());
vi.mock("@/lib/tracker/storage", async () => (await import("./jobsHarness")).trackerMock());
vi.mock("@/lib/resume/storage", async () => (await import("./jobsHarness")).resumeStorageMock());
vi.mock("next/navigation", async () => (await import("./jobsHarness")).navigationMock());
vi.mock("@/lib/analytics/funnel", async () => (await import("./jobsHarness")).funnelMock());
// A real session, so the enrichment is not stopped by the token read; the default harness client has none.
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: {
      getSession: async () => ({ data: { session: { access_token: "fixture-token" } }, error: null }),
      getUser: async () => ({ data: { user: null }, error: null }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
    },
    from: () => {
      throw new Error("FIXTURE: no database access from the jobs page tests");
    },
  }),
}));
vi.mock("react-toastify", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), error2: vi.fn(), info: vi.fn() }) }));

import JobsPage from "@/app/jobs/page";

const proPosts: any[] = [];

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  proPosts.length = 0;
  localStorage.clear();
  window.history.replaceState(null, "", "/jobs");
  (globalThis as any).fetch = vi.fn(async (url: any, init: any) => {
    if (String(url).includes("/api/jobs/pro")) {
      const body = JSON.parse(init?.body || "{}");
      proPosts.push(body);
      const jobs = (body.ids || []).map((id: string) => ({
        id,
        company: `Enriched Co ${id}`,
        logo_url: `https://cdn.fixture.invalid/${id}.png`,
      }));
      return { ok: true, status: 200, json: async () => ({ jobs }) } as any;
    }
    return { ok: true, status: 200, json: async () => ({}) } as any;
  });
});
afterEach(() => {
  cleanup();
  delete (globalThis as any).fetch;
  window.history.replaceState(null, "", "/jobs");
});

describe("the Pro answer landing after the feed has rendered", () => {
  it("enriches the rows on screen with one request for their ids and no second pool read", async () => {
    h.user = { id: "late-pro-user", email: "fixture@example.invalid" };
    // A cold load: the feed goes out before the billing answer is known.
    h.isPro = false;
    h.proDefinitive = false;
    h.transport = async () => page([fixtureJob(1), fixtureJob(2), fixtureJob(3)], true, 40);

    render(<JobsPage />);
    await flush();
    const poolReadsBefore = h.calls.length;
    expect(poolReadsBefore).toBeGreaterThan(0);
    expect(screen.getAllByRole("heading", { name: "Fixture Analyst 1" })[0]).toBeTruthy();
    expect(proPosts.length).toBe(0);

    // The billing answer lands.
    h.isPro = true;
    h.proDefinitive = true;
    await act(async () => {
      window.dispatchEvent(new Event("careermonke_pro_updated"));
    });
    await flush();

    // One request, for exactly the rows on screen.
    expect(proPosts.length).toBe(1);
    expect([...proPosts[0].ids].sort()).toEqual(["fx-1", "fx-2", "fx-3"]);
    // The clause that matters: the enrichment did not cost another jobs_public read.
    expect(h.calls.length).toBe(poolReadsBefore);
    // And the rows the enrichment touched are the rows now on screen.
    expect(screen.getAllByRole("heading", { name: "Fixture Analyst 1" })[0]).toBeTruthy();
  });

  it("does not ask again for the same ids on a later re-render", async () => {
    h.user = { id: "late-pro-user", email: "fixture@example.invalid" };
    h.isPro = false;
    h.proDefinitive = false;
    h.transport = async () => page([fixtureJob(1)], true, 40);

    render(<JobsPage />);
    await flush();
    h.isPro = true;
    h.proDefinitive = true;
    await act(async () => {
      window.dispatchEvent(new Event("careermonke_pro_updated"));
    });
    await flush();
    expect(proPosts.length).toBe(1);

    // A second billing event for the same rows: nothing to ask for again.
    await act(async () => {
      window.dispatchEvent(new Event("careermonke_pro_updated"));
    });
    await flush();
    expect(proPosts.length).toBe(1);
  });

  // The cold dump's actual order: the billing answer lands at 13.0s with nothing on screen, and the rows only arrive
  // at 42.7s when isPro is already true. Nothing fires on a Pro transition there, so this case has to work on its own.
  it("enriches rows that arrive after the Pro answer is already in", async () => {
    h.user = { id: "cold-pro-user", email: "fixture@example.invalid" };
    h.isPro = true;
    h.proDefinitive = true;
    const pendingRows = deferred<any>();
    h.transport = () => pendingRows.promise;

    render(<JobsPage />);
    await flush();
    // Nothing on screen yet, so there is nothing to enrich.
    expect(proPosts.length).toBe(0);
    const poolReadsBefore = h.calls.length;

    await act(async () => {
      pendingRows.resolve(page([fixtureJob(1), fixtureJob(2)], true, 40));
    });
    await flush();

    expect(proPosts.length).toBe(1);
    expect([...proPosts[0].ids].sort()).toEqual(["fx-1", "fx-2"]);
    expect(poolReadsBefore).toBeGreaterThan(0);

    const poolReadsAfterArrival = h.calls.length;
    // And the dedupe does not swallow the case: a later Pro event for these same rows asks for nothing again.
    await act(async () => {
      window.dispatchEvent(new Event("careermonke_pro_updated"));
    });
    await flush();
    expect(proPosts.length).toBe(1);
    // The Pro event itself asked for nothing: no further enrichment and no jobs_public read behind it.
    expect(h.calls.length).toBe(poolReadsAfterArrival);
  });
});
