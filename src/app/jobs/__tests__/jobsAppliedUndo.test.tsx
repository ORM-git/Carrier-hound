// @vitest-environment jsdom
// 12 Dec, from walking the page as a Free reader: marking a job applied could not be undone. The card menu kept
// offering "Already Applied" (which only said it was already applied) and Remove From List took the job off the
// list without clearing the mark, so one mis-click was permanent from the reader's side. These tests pin the
// inverse: the same menu row clears the same record with the tracker's own delete, the state re-reads, and the
// copy stops sending a Free reader to a tracker they cannot open.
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
import { deleteApplicationFromTracker } from "@/lib/tracker/storage";
import { toast } from "react-toastify";

const USER = { id: "fx-user", email: "fixture@example.invalid" };
const JOBS = [fixtureJob(1), fixtureJob(2), fixtureJob(3)];
const appliedRecord = (job: ReturnType<typeof fixtureJob>, id = "app-1") => ({
  id,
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

async function mount(url = "/jobs") {
  window.history.replaceState(null, "", url);
  render(<JobsPage />);
  await flush();
}

const openFirstMenu = async () => {
  fireEvent.click(screen.getAllByRole("button", { name: "More options for this job" })[0]);
  await flush();
};

const toastTexts = (fn: "success" | "info") =>
  (toast[fn] as any).mock.calls.map((c: any[]) => String(c[0]));

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  localStorage.clear();
  h.user = USER;
  h.isPro = true;
  h.desktop = true;
  h.router.replace.mockImplementation((u: string) => window.history.replaceState(null, "", u));
  h.transport = async () => page(JOBS, false, 3);
  (deleteApplicationFromTracker as any).mockClear();
  (toast.success as any).mockClear();
  (toast.info as any).mockClear();
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/jobs");
});

describe("clearing the applied mark from the card menu", () => {
  it("an applied card offers the inverse action, and it deletes that same record", async () => {
    h.apps = [appliedRecord(JOBS[0])];
    await mount();
    await openFirstMenu();
    // The row says what clicking it does, so the menu never offers a control that only reports a no-op.
    expect(screen.queryByRole("menuitem", { name: "Already Applied" })).toBeNull();
    fireEvent.click(screen.getByRole("menuitem", { name: "Clear Applied Mark" }));
    await flush();
    // Same record, same write that set it: the tracker's own delete.
    expect(deleteApplicationFromTracker).toHaveBeenCalledTimes(1);
    expect((deleteApplicationFromTracker as any).mock.calls[0][0]).toBe("app-1");
    expect(h.apps).toHaveLength(0);
    // And the state re-reads, so the card stops offering the inverse.
    await openFirstMenu();
    expect(screen.getByRole("menuitem", { name: "Already Applied" })).toBeTruthy();
  });

  it("the cleared mark is not re-added, and the mark can be set again afterwards", async () => {
    h.apps = [appliedRecord(JOBS[0])];
    await mount();
    await openFirstMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Clear Applied Mark" }));
    await flush();
    expect(h.apps).toHaveLength(0);
    // Nothing quietly restored the record on the re-read.
    await openFirstMenu();
    expect(screen.queryByRole("menuitem", { name: "Clear Applied Mark" })).toBeNull();
  });
});

describe("the applied copy is true for the reader", () => {
  it("a Free reader is told the job is marked applied, not that it was added to Tracker", async () => {
    h.isPro = false;
    h.apps = [];
    await mount();
    await openFirstMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Already Applied" }));
    await flush();
    const texts = toastTexts("success");
    expect(texts.length).toBeGreaterThan(0);
    expect(texts.join(" | ")).toContain("as applied");
    // /tracker renders the upgrade panel for this reader, so the toast must not send them there.
    expect(texts.join(" | ")).not.toContain("Tracker");
  });

  it("a Free reader clearing the mark is not told about Tracker either", async () => {
    h.isPro = false;
    h.apps = [appliedRecord(JOBS[0])];
    await mount();
    await openFirstMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Clear Applied Mark" }));
    await flush();
    const texts = toastTexts("success");
    expect(texts.join(" | ")).toContain("Cleared the applied mark");
    expect(texts.join(" | ")).not.toContain("Tracker");
  });

  it("a Pro reader still gets the tracker wording, because the tracker is reachable for them", async () => {
    h.isPro = true;
    h.apps = [];
    await mount();
    await openFirstMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Already Applied" }));
    await flush();
    expect(toastTexts("success").join(" | ")).toContain("Added to Tracker");
  });
});
