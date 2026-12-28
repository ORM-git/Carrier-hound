// @vitest-environment jsdom
// Owner bar, 13 Dec: no error page anywhere in the path - and no plausible claim made from no evidence. A failed first
// load used to render "No positions currently found. We refresh verified career site postings regularly.", which tells
// the reader the market is empty when the truth is we could not ask. Empty is a fact about the corpus; an error is a
// fact about the request.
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

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  localStorage.clear();
  window.history.replaceState(null, "", "/jobs");
  h.user = { id: "fx-pro", email: "pro@example.invalid" };
  h.isPro = true;
});
afterEach(() => cleanup());

describe("a failure is never reported as an empty market", () => {
  it("a first-page failure with no rows shows the error block, not the empty state", async () => {
    h.transport = async () => ({ jobs: [], totalCount: null, nextCursor: null, hasNextPage: false, error: "network down" });
    render(<JobsPage />);
    await flush();
    await waitFor(() => expect(screen.queryByTestId("search-degraded-state")).toBeTruthy(), { timeout: 8000 });
    expect(document.body.textContent).toContain("Couldn't load jobs");
    expect(document.body.textContent).not.toContain("No positions currently found");
    // Revert-first: restore `res.error === "degraded"` and this fails - the reader lands on the empty-market line.
  }, 20000);

  it("a 503 with degraded deadline-empty is the failure state, not an empty list (row 380)", async () => {
    // Row 380's own shape, staged here because it cannot be induced from outside the route (staged-inside rule, 27 Dec).
    // The route answers this exact body on a deadline with nothing to serve - deadlineFallback.ts:335, :704 and :917 -
    // and the client's service turns it into error "degraded" (service.ts:1403). A page that renders it as "no
    // positions match" tells the reader the corpus is empty when the truth is that our read gave way.
    h.transport = async () => ({
      jobs: [],
      totalCount: null,
      nextCursor: null,
      hasNextPage: false,
      error: "degraded",
      degraded: "deadline-empty",
    });
    render(<JobsPage />);
    await flush();
    await waitFor(() => expect(screen.queryByTestId("search-degraded-state")).toBeTruthy(), { timeout: 8000 });
    expect(document.body.textContent).toContain("Couldn't load jobs");
    // Both empty sentences are claims about the corpus. Neither may appear for a failed read.
    expect(document.body.textContent).not.toContain("No positions currently found");
    expect(document.body.textContent).not.toContain("No positions match your active filters");
    // Revert-first: exclude the degraded answer from `isRequestFailure` at page.tsx:2597 (the pre-fix shape) and this
    // cell goes red while the three around it stay green.
  }, 20000);

  it("a category page with nothing to show names the pick, not the market", async () => {
    // 25 Dec 2026, the owner's own words: "Healthcare me abhi bhi no positions currently found likh rha he". The page's
    // filter count did not include the taxonomy pick the bar has written since 24 Dec, so a page whose only filter was
    // the category fell through to the sentence it uses when the reader has set nothing at all - and that sentence says
    // the market is empty, not that the pick matched nothing. Same empty answer, the honest sentence.
    window.history.replaceState(null, "", "/jobs?jobFunctionCategory=Healthcare");
    h.transport = async () => ({ jobs: [], totalCount: 0, nextCursor: null, hasNextPage: false });
    render(<JobsPage />);
    await flush();
    await waitFor(() => expect(document.body.textContent).toContain("No positions match your active filters"), { timeout: 8000 });
    expect(document.body.textContent).not.toContain("No positions currently found");
  }, 20000);

  it("a genuinely empty answer with no error still shows the empty-market message", async () => {
    h.transport = async () => ({ jobs: [], totalCount: 0, nextCursor: null, hasNextPage: false });
    render(<JobsPage />);
    await flush();
    await waitFor(() => expect(document.body.textContent).toContain("No positions currently found"), { timeout: 8000 });
    expect(screen.queryByTestId("search-degraded-state")).toBeNull();
  }, 20000);
});
