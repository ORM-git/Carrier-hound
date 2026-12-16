// @vitest-environment jsdom
// Owner, 16 Dec 2026: every entry into the demo lands on the same address, so demo mode is decided by the address and
// by nothing else. A client-side arrival (the signup card's View demo, an in-app link) must enter demo mode exactly
// like a full page load, while the arrival's own params still survive the filter-sync rewrite (owner, 14 Dec).
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { fixtureJob, flush, installBrowserStandIns, page, resetHarness, h } from "./jobsHarness";
import { resolveDemoArrival } from "@/lib/demo/demoFunnel";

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
  window.history.replaceState({}, "", "/jobs");
});

afterEach(cleanup);

describe("demo mode is owned by the pathname", () => {
  it("enters demo mode on a client-side arrival at /demo, where the page first rendered on another path", () => {
    // This is the signup card's View demo: the page's first render happens while the address is still /signup, which is
    // why the one-shot capture used to leave demo mode off for the whole visit.
    const { demo, entry } = resolveDemoArrival({
      pathname: "/demo",
      search: "",
      firstCommit: false,
      captured: { active: false, category: "", phase: "category" },
    });
    expect(demo).toBe(true);
    expect(entry?.phase).toBe("category");
  });

  it("keeps the arrival's own params on the first commit, so the filter-sync rewrite cannot strip them", () => {
    // Owner, 14 Dec: the filter-sync effect rewrites the query on its first pass. The first commit must use the entry
    // captured during the first render, not the (already rewritten) address.
    const captured = { active: true, category: "engineering", phase: "tour" as const };
    const { demo, entry } = resolveDemoArrival({
      pathname: "/demo",
      search: "",
      firstCommit: true,
      captured,
    });
    expect(demo).toBe(true);
    expect(entry).toBe(captured);
    expect(entry?.category).toBe("engineering");
    expect(entry?.phase).toBe("tour");
  });

  it("stays out of demo mode on any other pathname", () => {
    const { demo, entry } = resolveDemoArrival({
      pathname: "/jobs",
      search: "",
      firstCommit: false,
      captured: null,
    });
    expect(demo).toBe(false);
    expect(entry).toBeNull();
  });

  it("shows the chooser after a client-side arrival at /demo, and leaves the feed alone outside it", async () => {
    // Outside the demo: the guest feed renders and no demo surface does.
    h.transport = async () => page([fixtureJob(7, { id: "feed-7", title: "Plain Feed Role", category: "engineering" })], false);
    const first = render(<JobsPage />);
    await flush();
    expect(screen.queryByTestId("demo-category-step")).toBeNull();

    // The client-side arrival: the address commits to /demo and the page re-renders, exactly as the router does it.
    window.history.replaceState({}, "", "/demo");
    first.rerender(<JobsPage />);
    expect(await screen.findByTestId("demo-category-step")).toBeTruthy();
  });
});
