// @vitest-environment jsdom
// Owner, 20 Dec (via main): the seen mark used to be written only when the post-onboarding tour was completed or
// dismissed, so a reader who loaded /jobs and left left no record - and because that tour's rows outrank the feed they
// never saw their own jobs either: load, demo, no mark, reload, demo again, on every load. Marking it when the tour
// renders keeps the designed once-per-account-per-browser showing and makes the next load the reader's own feed.
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, waitFor } from "@testing-library/react";
import { fixtureJob, flush, installBrowserStandIns, page, resetHarness, h } from "./jobsHarness";
import { postOnboardingDemoKey } from "@/lib/demo/postOnboardingDemo";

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
  fixtureJob(i + 1, { id: `demo-${i + 1}`, title: `Demo Role ${i + 1}`, company: `Demo Company ${i + 1}`, category: "engineering" })
);

function jsonResponse(payload: unknown, ok = true, status = 200) {
  return { ok, status, json: async () => payload } as unknown as Response;
}

function installFetch() {
  globalThis.fetch = (async (input: any) => {
    const url = typeof input === "string" ? input : String(input?.url ?? input);
    if (url.startsWith("/api/jobs/categories")) {
      return jsonResponse({ categories: [{ id: "engineering", label: "Engineering", count: 4200 }] });
    }
    if (url.startsWith("/api/account/status")) {
      return jsonResponse({ onboardingCompletedAt: "2026-12-19T10:00:00.000Z" });
    }
    if (url.startsWith("/api/jobs/demo/session")) return jsonResponse({ token: "demo-token", ids: TEN.map((job) => job.id) });
    if (url.startsWith("/api/jobs/demo?")) return jsonResponse({ jobs: TEN });
    return jsonResponse({}, false, 404);
  }) as unknown as typeof fetch;
}

describe("the post-onboarding demo's seen mark", () => {
  beforeEach(() => {
    resetHarness();
    installBrowserStandIns();
    installFetch();
    window.history.replaceState({}, "", "/jobs");
    window.localStorage.clear();
  });
  afterEach(cleanup);

  it("is written when the tour renders, so the reader's next load is their own feed", async () => {
    h.user = { id: "onboarded-1", email: "onboarded@example.test" };
    h.isPro = false;
    h.proDefinitive = true;
    h.session = { access_token: "test-token" };
    h.transport = async () => page([fixtureJob(7, { id: "feed-7", title: "Plain Feed Role", category: "engineering", matchScore: 88 })], false);
    render(<JobsPage />);
    await flush();
    try {
      await waitFor(() => expect(window.localStorage.getItem(postOnboardingDemoKey("onboarded-1"))).toBe("1"), { timeout: 12000 });
    } catch (err) {
      console.log("localStorage keys:", JSON.stringify(Object.keys(window.localStorage)));
      console.log("key wanted:", postOnboardingDemoKey("onboarded-1"));
      throw err;
    }
  }, 20000);
});
