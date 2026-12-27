// @vitest-environment jsdom
// Accessibility audit of the two screens a guest meets with no account and no way to recover: the five-step tour and
// the state the pricing return leaves. Owner asked for this before the funnel ships (14 Dec).
//
// jsdom has no layout, so axe skips colour-contrast and target-size there: those are reported as not-run, not as
// passing. Everything structural (names, roles, aria wiring, focusable content, headings) is checked.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import axe from "axe-core";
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

const TWELVE = Array.from({ length: 12 }, (_, i) =>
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
    if (url.startsWith("/api/jobs/demo/session")) {
      return jsonResponse({ token: "demo-token", ids: TWELVE.map((job) => job.id) });
    }
    if (url.startsWith("/api/jobs/demo?")) {
      const parsed = new URL(url, "https://x.test");
      const id = parsed.searchParams.get("id");
      if (id) {
        const one = TWELVE.find((job) => job.id === id);
        return one ? jsonResponse({ jobs: [one] }) : jsonResponse({}, false, 404);
      }
      return jsonResponse({ jobs: TWELVE });
    }
    return jsonResponse({}, false, 404);
  }) as typeof fetch;
}

/** Structural axe rules only: jsdom cannot judge colour or target size, so claiming they pass would be a lie. */
const RUNNABLE = { runOnly: { type: "tag" as const, values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "best-practice"] } };

// The selector is resolved by axe at run time, not captured before it: the tour re-renders as it positions itself, so
// a node held from the previous frame is detached by the time axe walks the tree.
async function seriousViolations(selector: string) {
  const results = await axe.run({ include: [[selector]] }, RUNNABLE);
  return results.violations
    .filter((v) => v.impact === "serious" || v.impact === "critical")
    .map((v) => `${v.id} (${v.impact}): ${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(", ")}`);
}

beforeAll(() => installBrowserStandIns());
beforeEach(() => {
  resetHarness();
  installFetch();
});
afterEach(cleanup);

describe("the five-step tour, as a guest sees it", () => {
  it("has no serious or critical structural violation", async () => {
    window.history.replaceState({}, "", "/demo");
    render(<JobsPage />);

    // The tour mounts once the twelve rows are on screen. There is no category step to click through any more
    // (owner, 15 Dec), so the tour is the first thing a guest meets.
    const tour = await waitFor(() => {
      const el = document.querySelector('[role="dialog"]');
      if (!el) throw new Error("the tour has not rendered yet");
      return el as HTMLElement;
    }, { timeout: 4000 });

    expect(tour).toBeTruthy();
    expect(await seriousViolations('[role="dialog"]')).toEqual([]);
  });
});

describe("the state the pricing return leaves", () => {
  it("has no serious or critical structural violation on the feed", async () => {
    window.history.replaceState({}, "", "/demo?category=engineering&phase=post_pricing");
    h.transport = async () => page([fixtureJob(9, { id: "feed-9", title: "Masked Feed Role", category: "engineering" })], false);
    render(<JobsPage />);

    const openRow = (await screen.findAllByText("Demo Role 1"))[0];
    expect(openRow).toBeTruthy();
    expect(await seriousViolations("[data-testid='job-card']")).toEqual([]);
  });
});
