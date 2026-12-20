// @vitest-environment jsdom
// The salary floor resolves its country the way the feed does (main, 20 Dec 2026). The pure cells in
// feedCountry.test.ts compose the two resolvers by hand, so they pin the intent and not the page's use of it - the one
// line that is the actual fix was uncovered, and reverting it left every cell green. This cell asserts the currency the
// page actually puts on the request.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, waitFor } from "@testing-library/react";
import { fixtureJob, flush, h, installBrowserStandIns, page, resetHarness } from "./jobsHarness";

vi.mock("@/lib/jobs/service", async () => (await import("./jobsHarness")).jobsServiceMock());
vi.mock("@/lib/auth/session", async () => (await import("./jobsHarness")).sessionMock());
vi.mock("@/lib/billing/subscription", async () => (await import("./jobsHarness")).billingMock());
vi.mock("@/lib/tracker/storage", async () => (await import("./jobsHarness")).trackerMock());
vi.mock("@/lib/resume/storage", async () => (await import("./jobsHarness")).resumeStorageMock());
vi.mock("next/navigation", async () => (await import("./jobsHarness")).navigationMock());
vi.mock("@/lib/analytics/funnel", async () => (await import("./jobsHarness")).funnelMock());
vi.mock("@/lib/supabase/client", async () => (await import("./jobsHarness")).supabaseClientMock());
vi.mock("react-toastify", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn() }) }));
vi.mock("@/components/billing/ProUpgradeScreen", () => ({ default: () => <div data-testid="upgrade" /> }));

import JobsPage from "@/app/jobs/page";

const sent: any[] = [];
const settle = () => waitFor(() => expect(document.body.textContent).not.toContain("Loading Positions..."), { timeout: 10000 });

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  localStorage.clear();
  sessionStorage.clear();
  // No country in the URL and nothing saved: the reader who must get India.
  window.history.replaceState(null, "", "/jobs");
  sent.length = 0;
  h.transport = async (opts: any) => {
    sent.push(opts);
    return page([fixtureJob(1)], false);
  };
});
afterEach(() => cleanup());

describe("the salary floor a reader's request carries", () => {
  it("is read in rupees when the reader picked no country", async () => {
    render(<JobsPage />);
    await flush();
    await settle();
    await waitFor(() => expect(sent.length).toBeGreaterThan(0), { timeout: 10000 });
    // The currency the page puts on the request - the number the server compares a salary floor against. Before the
    // fix this was USD while the feed ran India.
    expect(sent[0].salaryCurrency).toBe("INR");
  }, 20000);
});
