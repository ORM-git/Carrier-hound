// @vitest-environment jsdom
// Owner, 14 Dec: getLiveJobById returned null for both a Pro-masked job and a job that does not exist, so the URL
// state and the not-found branch could not tell them apart. The read is now discriminated (found | masked | missing)
// and every caller has to say which one it got. This pins the page half: a withheld read never renders as "job not
// found", and it never invents a paywall for itself either (that is a product decision still with the owner).
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { flush, h, installBrowserStandIns, page, resetHarness } from "./jobsHarness";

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
afterEach(cleanup);

const NOT_FOUND = /job (?:not found|no longer available)|couldn.t find (?:that|this) job|this job is no longer/i;

describe("a withheld job read is not a missing job", () => {
  it("a masked detail read keeps the id and never shows the not-found surface", async () => {
    h.transport = async () => page([], false, 0);
    h.byIdMasked = true;
    window.history.replaceState(null, "", "/jobs?id=withheld-1");
    render(<JobsPage />);
    await flush();

    await waitFor(() => expect(document.body.textContent || "").not.toBe(""));
    expect(document.body.textContent || "").not.toMatch(NOT_FOUND);
    // The id survives: a withheld read must not clear the reader's place in the URL.
    expect(window.location.search).toContain("id=withheld-1");
  });

  it("a missing detail read is still allowed to say not found", async () => {
    // The other half: without this, "never shows not-found" would pass by never showing it at all.
    h.transport = async () => page([], false, 0);
    h.byIdMasked = false;
    window.history.replaceState(null, "", "/jobs?id=absent-1");
    render(<JobsPage />);
    await flush();
    await waitFor(() => expect(screen.getByTestId("job-not-found-state")).toBeTruthy());
  });
});
