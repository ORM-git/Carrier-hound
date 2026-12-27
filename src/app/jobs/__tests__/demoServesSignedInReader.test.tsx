// @vitest-environment jsdom
// Owner, 16 Dec 2026: the demo comes before payment, so a signed-in reader who has NOT paid is exactly who the tour is
// for - /start offers them View demo and /demo must serve it. Only a paying reader is sent to the real feed, and the
// decision waits for a definitive plan. These three cases pin the rule; each one fails if the rule is removed.
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, waitFor } from "@testing-library/react";
import { fixtureJob, flush, installBrowserStandIns, resetHarness, h } from "./jobsHarness";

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

function jsonResponse(payload: unknown) {
  return { ok: true, status: 200, json: async () => payload } as unknown as Response;
}

function installFetch() {
  globalThis.fetch = (async (input: any) => {
    const url = typeof input === "string" ? input : String(input?.url ?? input);
    if (url.startsWith("/api/jobs/categories")) {
      return jsonResponse({ categories: [{ id: "engineering", label: "Engineering", count: 4200 }] });
    }
    if (url.startsWith("/api/jobs/demo/session")) {
      return jsonResponse({ token: "demo-token", ids: TEN.map((job) => job.id) });
    }
    if (url.startsWith("/api/jobs/demo?")) {
      return jsonResponse({ jobs: TEN });
    }
    return jsonResponse({});
  }) as unknown as typeof fetch;
}

describe("a signed-in reader at /demo", () => {
  beforeEach(() => {
    resetHarness();
    installBrowserStandIns();
    installFetch();
    window.history.replaceState({}, "", "/demo?category=engineering");
    window.localStorage.clear();
  });
  afterEach(cleanup);

  it("keeps the demo for a reader who has not paid", async () => {
    h.user = { id: "unpaid-1", email: "unpaid@example.test" };
    h.isPro = false;
    h.proDefinitive = true;
    render(<JobsPage />);
    await flush();
    await waitFor(() => expect(document.querySelector('[data-demo="1"]')).not.toBeNull());
    expect(h.router.replace).not.toHaveBeenCalledWith("/jobs");
  });

  it("sends a paying reader to the real feed", async () => {
    h.user = { id: "paid-1", email: "paid@example.test" };
    h.isPro = true;
    h.proDefinitive = true;
    render(<JobsPage />);
    await waitFor(() => expect(h.router.replace).toHaveBeenCalledWith("/jobs"));
  });

  it("decides nothing while the plan is still unknown", async () => {
    h.user = { id: "unknown-1", email: "unknown@example.test" };
    h.isPro = false;
    h.proDefinitive = false;
    render(<JobsPage />);
    await flush();
    expect(h.router.replace).not.toHaveBeenCalledWith("/jobs");
  });
});
