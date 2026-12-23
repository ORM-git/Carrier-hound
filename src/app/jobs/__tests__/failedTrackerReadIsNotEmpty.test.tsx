// @vitest-environment jsdom
// 23 Dec: the jobs page dropped the tracker read's own failure flag. `readTrackedApplications` returns
// `{ apps, readFailed }` and its comment says why ("a page can say so instead of drawing an empty board"), the tracker
// page has acted on it since 18 Dec (`TrackerPageInner.tsx:141`), and the jobs page went through
// `getTrackedApplications`, which returns `apps` only. So a read that could not answer printed "No tracked
// applications yet" / "No saved jobs yet" - a claim about the reader's own data, made because a read failed.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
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
const JOBS = [fixtureJob(1), fixtureJob(2)];
const appliedRecord = (job: ReturnType<typeof fixtureJob>) => ({
  id: `app-${job.id}`,
  jobId: job.id,
  company: job.company,
  title: job.title,
  location: job.location,
  stage: "applied",
  notes: "",
  appliedAt: new Date().toISOString(),
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
});

async function mount(url: string) {
  window.history.replaceState(null, "", url);
  render(<JobsPage />);
  await flush();
}

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  localStorage.clear();
  sessionStorage.clear();
  h.user = USER;
  h.isPro = true;
  h.desktop = true;
  h.transport = async () => page(JOBS, false, JOBS.length);
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/jobs");
});

describe("a tracker read that could not answer is not an empty tracker", () => {
  it("the applied tab says the read failed, not that the reader has no applications", async () => {
    h.apps = [];
    h.trackerReadFailed = true;
    await mount("/jobs?tab=applied");
    expect(screen.getByText("Couldn't load your tracked applications")).toBeTruthy();
    // The sentence a reader would screenshot: it asserts their own tracker is empty while the read failed.
    expect(screen.queryByText("No tracked applications yet")).toBeNull();
    expect(screen.getByText(/couldn't read your tracked applications just now/i)).toBeTruthy();
  });

  it("the saved tab says the read failed, not that the reader has saved nothing", async () => {
    h.apps = [];
    h.trackerReadFailed = true;
    await mount("/jobs?tab=saved");
    expect(screen.getByText("Couldn't load your saved jobs")).toBeTruthy();
    expect(screen.queryByText("No saved jobs yet")).toBeNull();
    expect(screen.getByText(/couldn't read your saved jobs just now/i)).toBeTruthy();
  });

  it("an empty tracker that read cleanly still says nothing yet - the flag does not swallow the real empty state", async () => {
    h.apps = [];
    h.trackerReadFailed = false;
    await mount("/jobs?tab=applied");
    expect(screen.getByText("No tracked applications yet")).toBeTruthy();
    expect(screen.queryByText("Couldn't load your tracked applications")).toBeNull();
  });

  it("a failed read with rows in hand still lists them, because rows are the answer either way", async () => {
    h.apps = [appliedRecord(JOBS[0])];
    h.trackerReadFailed = true;
    await mount("/jobs?tab=applied");
    expect(screen.queryByText("Couldn't load your tracked applications")).toBeNull();
    expect(screen.getAllByText(JOBS[0].title).length).toBeGreaterThan(0);
  });
});
