// @vitest-environment jsdom
// #1612, QA request (comment 7598337706): pin the branch this PR adds, at the seam the user sees.
// The tracker read is not part of the feed query key, so a failed read used to be indistinguishable from an
// empty tracker: the Applied tab said "No tracked applications yet" when it simply did not know. These four
// cases are the whole fix: degraded+empty shows the block, healthy+empty keeps the empty state, degraded with
// rows shows the rows, and Retry recovers once the read answers.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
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

import JobsPage from "@/app/jobs/page";

const USER = { id: "fx-user", email: "fixture@example.invalid" };
const app = (jobId: string) => ({
  id: `app-${jobId}`,
  jobId,
  company: "Fixturecorp",
  title: `Fixture Analyst ${jobId.replace("fx-", "")}`,
  stage: "applied" as const,
  createdAt: "2026-11-01T00:00:00Z",
  updatedAt: "2026-11-01T00:00:00Z",
});
const block = () => screen.queryByTestId("tracker-degraded-state");
const EMPTY_APPLIED = "No tracked applications yet";

async function mountApplied() {
  window.history.replaceState(null, "", "/jobs?tab=applied");
  render(<JobsPage />);
  await flush(20);
}

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/jobs");
});

describe("Applied tab: a failed tracker read is not an empty tracker", () => {
  it("shows the degraded block and never the empty state", async () => {
    h.user = USER;
    h.isPro = true;
    h.trackerDegraded = true;
    h.apps = [];
    await mountApplied();
    expect(block()).not.toBeNull();
    expect(screen.queryByText(EMPTY_APPLIED)).toBeNull();
  });

  it("keeps the empty state when the read answers and there is nothing tracked", async () => {
    h.user = USER;
    h.isPro = true;
    h.trackerDegraded = false;
    h.apps = [];
    await mountApplied();
    expect(block()).toBeNull();
    expect(screen.getByText(EMPTY_APPLIED)).toBeTruthy();
  });

  it("shows the rows, not the block, when a degraded read still has rows", async () => {
    h.user = USER;
    h.isPro = true;
    h.trackerDegraded = true;
    h.apps = [app("fx-2")];
    h.byId = async (id: string) => fixtureJob(Number(id.replace("fx-", "")));
    await mountApplied();
    expect(block()).toBeNull();
    expect(screen.getAllByText("Fixture Analyst 2").length).toBeGreaterThan(0);
  });

  it("Retry re-reads the tracker and recovers to the rows", async () => {
    h.user = USER;
    h.isPro = true;
    h.trackerDegraded = true;
    h.apps = [];
    await mountApplied();
    expect(block()).not.toBeNull();

    // The read answers on the second attempt: same harness boundary, healthy data.
    h.trackerDegraded = false;
    h.apps = [app("fx-2")];
    h.byId = async (id: string) => fixtureJob(Number(id.replace("fx-", "")));
    fireEvent.click(screen.getByRole("button", { name: /retry/i }));
    await flush(20);

    expect(block()).toBeNull();
    expect(screen.getAllByText("Fixture Analyst 2").length).toBeGreaterThan(0);
    expect(screen.queryByText(EMPTY_APPLIED)).toBeNull();
  });
});
