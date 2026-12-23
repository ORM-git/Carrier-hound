// @vitest-environment jsdom
// Live walk, 23 Dec 2026, Pro on /jobs?tab=saved after a full reload: the search box held "videographer" and the
// Active row and the Current filters panel both listed it as applied, while the Saved list still showed the
// unfiltered records (and Applied still showed its own). The search never ran on those tabs - they are built in the
// page from the tracker, not from a server query - so the page claimed a filter that did nothing, on the two tabs
// where a reader checks whether their saved job or their application is still there.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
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
const QA = fixtureJob(1, { title: "QA Walk Role", company: "Walk Co" });
const VID = fixtureJob(2, { title: "Videographer", company: "Film Co" });
const JOBS = [QA, VID];
const record = (job: ReturnType<typeof fixtureJob>, stage: "saved" | "applied", id: string) => ({
  id,
  jobId: job.id,
  company: job.company,
  title: job.title,
  location: job.location,
  stage,
  notes: "",
  appliedAt: stage === "applied" ? new Date().toISOString() : "",
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
});

async function mount(url: string) {
  window.history.replaceState(null, "", url);
  const view = render(<JobsPage />);
  await act(async () => { await flush(); });
  return view;
}

const cardTitles = () =>
  Array.from(document.querySelectorAll('[data-testid="job-card"]')).map((el) => el.textContent || "");

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  h.desktop = true;
  localStorage.clear();
  sessionStorage.clear();
  h.user = USER;
  h.isPro = true;
  h.apps = [record(QA, "saved", "app-qa"), record(VID, "saved", "app-vid"), record(VID, "applied", "app-vid-applied")];
  h.transport = async () => page(JOBS, false, JOBS.length);
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/jobs");
});

describe("the search box narrows the reader's own lists", () => {
  it("keeps only the saved record the term names", async () => {
    await mount("/jobs?tab=saved&search=videographer");
    // The box writes a debounced value, so the narrowed list arrives after the debounce, not on first paint.
    await waitFor(() => expect(cardTitles().some((t) => t.includes("QA Walk Role"))).toBe(false), { timeout: 4000 });
    expect(cardTitles().some((t) => t.includes("Videographer"))).toBe(true);
  });

  it("shows the empty state, not the unfiltered records, when nothing in the list matches", async () => {
    await mount("/jobs?tab=saved&search=zzqqxxv");
    await waitFor(() => expect(cardTitles()).toHaveLength(0), { timeout: 4000 });
    expect(screen.getByText("No saved jobs match your active filters")).toBeTruthy();
  });

  it("narrows the applied list the same way", async () => {
    await mount("/jobs?tab=applied&search=zzqqxxv");
    await waitFor(() => expect(cardTitles()).toHaveLength(0), { timeout: 4000 });
    expect(screen.getByText("No applied jobs match your active filters")).toBeTruthy();
  });
});

describe("the job-type control on the reader's own lists", () => {
  it("narrows the saved list when the type is committed in the URL", async () => {
    // The walk also reported Part-time ticking on this tab without the list changing and without the URL taking a
    // jobType. The page's own client filter already reads selectedJobType for these tabs; this cell pins that half, so
    // a later change cannot make the type silently stop applying while the chip still claims it.
    await mount("/jobs?tab=saved&jobType=part-time");
    await waitFor(() => expect(cardTitles()).toHaveLength(0), { timeout: 4000 });
    expect(screen.getByText("No saved jobs match your active filters")).toBeTruthy();
  });
});
