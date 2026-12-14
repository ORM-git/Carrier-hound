// @vitest-environment jsdom
// A9, at the page rather than in the code: a reader whose own burst trips the feed's rate limit must not be told the
// jobs directory is broken. The page is mounted with the REAL jobs service and only the network stubbed, so this pins
// what a 429 with `Retry-After` actually renders - the sentence, and a Retry that is held for the wait the route asked
// for instead of inviting a tap that can only be refused.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { h, installBrowserStandIns, resetHarness } from "./jobsHarness";

vi.mock("@/lib/auth/session", async () => (await import("./jobsHarness")).sessionMock());
vi.mock("@/lib/billing/subscription", async () => (await import("./jobsHarness")).billingMock());
vi.mock("@/lib/tracker/storage", async () => (await import("./jobsHarness")).trackerMock());
vi.mock("@/lib/resume/storage", async () => (await import("./jobsHarness")).resumeStorageMock());
vi.mock("next/navigation", async () => (await import("./jobsHarness")).navigationMock());
vi.mock("@/lib/analytics/funnel", async () => (await import("./jobsHarness")).funnelMock());
vi.mock("@/lib/supabase/client", async () => (await import("./jobsHarness")).supabaseClientMock());
vi.mock("react-toastify", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn() }) }));
vi.mock("@/components/monitoring/GlobalErrorReporter", () => ({ reportClientError: vi.fn() }));

vi.setConfig({ testTimeout: 30000 });

import JobsPage from "@/app/jobs/page";

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  localStorage.clear();
  window.history.replaceState(null, "", "/jobs");
  h.user = { id: "fx-pro", email: "pro@example.invalid" };
  h.isPro = true;
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("a rate limit the reader has to sit out", () => {
  it("says it is a rate limit with its wait, never the jobs directory", async () => {
    // Three seconds: above the service's own two-second threshold for waiting a limit out, and short enough for the
    // countdown to reach zero inside the test.
    vi.stubGlobal("fetch", vi.fn(async () =>
      new Response(JSON.stringify({ error: "Rate limit exceeded. Please try again shortly.", retryAfter: 3 }), {
        status: 429,
        headers: { "Retry-After": "3" },
      })
    ));

    render(<JobsPage />);

    await waitFor(() => expect(screen.queryByTestId("search-degraded-state")).toBeTruthy(), { timeout: 8000 });
    const card = screen.getByTestId("search-degraded-state");
    const copy = within(card).getByTestId("feed-failure-copy").textContent || "";
    expect(copy).toContain("loaded a lot of pages in a short time");
    expect(copy).toMatch(/Try again in [123] seconds?\./);
    expect(copy).not.toContain("jobs directory");
    expect(copy).not.toContain("temporary issue");

    // The Retry is held for the wait the route asked for, and says how long.
    const retry = within(card).getByRole("button", { name: /Retry in [123]s/ });
    expect((retry as HTMLButtonElement).disabled).toBe(true);

    // Once the wait has passed it becomes the ordinary Retry.
    await waitFor(
      () => expect((within(card).getByRole("button") as HTMLButtonElement).disabled).toBe(false),
      { timeout: 8000 }
    );
    expect(within(card).getByRole("button").textContent || "").toContain("Retry");
    expect(within(card).getByRole("button").textContent || "").not.toContain("Retry in");
  }, 25000);
});
