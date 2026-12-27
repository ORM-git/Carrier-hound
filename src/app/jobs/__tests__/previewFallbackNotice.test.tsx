// @vitest-environment jsdom
// A search answered from the public-preview list is a fallback, not the reader's search. The rows are the answer and
// they render; what must not happen is the page passing them off as what was asked for, or replacing them with a card.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { fixtureJob, flush, h, installBrowserStandIns, page, range, resetHarness } from "./jobsHarness";

vi.mock("@/lib/jobs/service", async () => (await import("./jobsHarness")).jobsServiceMock());
vi.mock("@/lib/auth/session", async () => (await import("./jobsHarness")).sessionMock());
vi.mock("@/lib/billing/subscription", async () => (await import("./jobsHarness")).billingMock());
vi.mock("@/lib/tracker/storage", async () => (await import("./jobsHarness")).trackerMock());
vi.mock("@/lib/resume/storage", async () => (await import("./jobsHarness")).resumeStorageMock());
vi.mock("next/navigation", async () => (await import("./jobsHarness")).navigationMock());
vi.mock("@/lib/analytics/funnel", async () => (await import("./jobsHarness")).funnelMock());
vi.mock("@/lib/supabase/client", async () => (await import("./jobsHarness")).supabaseClientMock());
vi.mock("react-toastify", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn() }) }));
vi.mock("@/components/monitoring/GlobalErrorReporter", () => ({ reportClientError: vi.fn() }));

import JobsPage from "@/app/jobs/page";

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  localStorage.clear();
  window.history.replaceState(null, "", "/jobs");
  h.user = { id: "fx-pro", email: "pro@example.invalid" };
  h.isPro = true;
});
afterEach(() => cleanup());

describe("a search answered from the preview list", () => {
  it("renders the rows and says they are a fallback, instead of a card where the list should be", async () => {
    h.transport = async () => ({
      ...page(range(1, 25).map((i) => fixtureJob(i)), false, 100),
      isDegraded: true,
      widerSet: true,
      degradedReason: "preview-fallback",
    });

    render(<JobsPage />);
    await flush();

    await waitFor(() => expect(document.querySelectorAll("[data-job-id]").length).toBeGreaterThanOrEqual(25), { timeout: 8000 });
    // No failure block over rows we were sent.
    expect(screen.queryByTestId("search-degraded-state")).toBeNull();
    // And the line above them says what they are.
    expect(screen.getByTestId("feed-degraded-preview").textContent || "").toMatch(/could not be loaded from your search/i);
    expect(screen.getByTestId("feed-degraded-preview").textContent || "").toMatch(/recent jobs instead/i);
  }, 20000);
});
