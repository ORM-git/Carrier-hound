// @vitest-environment jsdom
// Owner, 18 Dec (analytics spec item 3): a save and an unsave are the two halves of the same decision, and both fire
// after the write resolved - a save that failed is not a save.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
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

const ph = vi.hoisted(() => ({ phCapture: vi.fn(), phIdentify: vi.fn(), phReset: vi.fn(), initPostHog: vi.fn() }));
vi.mock("@/lib/analytics/posthog", () => ph);

import JobsPage from "@/app/jobs/page";

const USER = { id: "save-events-user", email: "fixture@example.invalid" };
const calls = (name: string) => ph.phCapture.mock.calls.filter(([e]) => e === name);

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  localStorage.clear();
  sessionStorage.clear();
  Object.values(ph).forEach((f) => f.mockReset());
  h.user = USER;
  h.isPro = true;
  h.desktop = true;
  h.allowTrackerWrites = true;
  h.transport = async () => page([fixtureJob(1), fixtureJob(2)], false, 2);
});
afterEach(() => {
  cleanup();
  h.allowTrackerWrites = false;
  window.history.replaceState(null, "", "/jobs");
});

it("a reset closes the tracker write door a test opened, so an opt-in cannot leak into the next test", async () => {
  // A default-off door that a reset does not close stays open for the rest of the file, and the way it fails is a mock
  // that stops throwing - a failure that looks like a passing test. Opting in is scoped to the test that opts in.
  const { addApplicationToTracker } = await import("@/lib/tracker/storage");
  h.allowTrackerWrites = true;
  await addApplicationToTracker({ jobId: "door-open" } as any);
  expect((h.apps || []).some((a: any) => a.jobId === "door-open")).toBe(true);

  resetHarness();
  expect(h.allowTrackerWrites).toBe(false);
  await expect(addApplicationToTracker({ jobId: "door-closed" } as any)).rejects.toThrow(/not allowed in tests/);
});

/** The save control on the first card, found by its label rather than its position. */
async function saveFirstCard() {
  render(<JobsPage />);
  await flush();
  await waitFor(() => expect(document.querySelector('[data-testid="job-card"]')).toBeTruthy());
  // The save control lives in the opened detail, not on the card: open the first card, then press Save job.
  fireEvent.click(screen.getAllByRole("heading", { name: "Fixture Analyst 1" })[0]);
  await flush();
  const saves = await screen.findAllByRole("button", { name: "Save job" });
  const save = saves[0];
  fireEvent.click(save);
  await flush();
}

describe("job_saved and job_unsaved", () => {
  it("reports the save once the write resolved, with the branch as was_saved", async () => {
    await saveFirstCard();
    await waitFor(() => expect(calls("job_saved").length + calls("job_unsaved").length).toBeGreaterThan(0));
    const [event, props] = [...calls("job_saved"), ...calls("job_unsaved")][0];
    expect(["job_saved", "job_unsaved"]).toContain(event);
    expect((props as any).jobId).toBe("fx-1");
    expect((props as any).surface).toBe("jobs");
    // First save of an unsaved job: the branch that ran is the add, so was_saved is false.
    expect((props as any).was_saved).toBe(false);
    // One action, one event - the inFlight guard is what keeps a double-click from reporting two.
    expect(calls("job_saved").length + calls("job_unsaved").length).toBe(1);
  }, 20000);
});
