// @vitest-environment jsdom
// Owner, 16 Dec 2026: the demo is recorded the moment the reader makes its choice, so /start can tell a reader who has
// been through it from one who has not. Nothing about the plain feed may write that marker.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { fixtureJob, flush, installBrowserStandIns, page, resetHarness, h } from "./jobsHarness";
import { DEMO_SEEN_KEY } from "@/lib/demo/demoFunnel";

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
    if (url.startsWith("/api/jobs/demo/session")) return jsonResponse({ token: "demo-token", ids: TEN.map((j) => j.id) });
    if (url.startsWith("/api/jobs/demo?")) return jsonResponse({ jobs: TEN });
    return jsonResponse({}, false, 404);
  }) as typeof fetch;
}

beforeAll(() => {
  installBrowserStandIns();
});

beforeEach(() => {
  resetHarness();
  installFetch();
  window.localStorage.clear();
  window.history.replaceState({}, "", "/demo");
});

afterEach(cleanup);

describe("the demo-seen marker", () => {
  it("is written when the reader makes the demo's choice", async () => {
    render(<JobsPage />);
    const option = await screen.findByRole("option", { name: /Engineering/i });
    fireEvent.click(option);
    await flush();
    expect((await screen.findAllByText("Demo Role 1")).length).toBeGreaterThan(0);
    expect(window.localStorage.getItem(DEMO_SEEN_KEY)).toBe("1");
  });

  it("is not written by the plain feed", async () => {
    window.history.replaceState({}, "", "/jobs");
    h.transport = async () => page([fixtureJob(7, { id: "feed-7", title: "Plain Feed Role", category: "engineering" })], false);
    render(<JobsPage />);
    await flush();
    expect(window.localStorage.getItem(DEMO_SEEN_KEY)).toBeNull();
  });
});
