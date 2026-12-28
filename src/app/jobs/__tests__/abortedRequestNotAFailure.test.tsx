// @vitest-environment jsdom
// 28 Dec 2026. A request the page abandons is not an answer: a filter change or a re-render replaces the request it had
// in flight, and the abandoned one used to come back through the failure path - a second dead attempt, then a degraded
// result - which painted "couldn't load jobs" over a list that was fine. The reader's page was never broken, and the
// card told them it was.
//
// The service marks that case (`aborted: true`, see lib/jobs/__tests__/abortIsNotAFailure.test.ts for both directions);
// this cell is the page's half: the rows already on screen stay, and nothing is recorded.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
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

import JobsPage from "@/app/jobs/page";

const USER = { id: "fx-user", email: "fixture@example.invalid" };
const jobs = (ids: number[]) => ids.map((i) => fixtureJob(i));
const cards = () => screen.queryAllByTestId("job-card").length;

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  localStorage.clear();
  h.user = USER;
  h.prefs = { updatedAt: "2026-01-01T00:00:00.000Z" } as any;
  h.transport = async () => page(jobs(range(1, 25)), false);
  window.history.replaceState(null, "", "/jobs");
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/jobs");
});

describe("a request the page abandons", () => {
  it("leaves the rows on screen and records no failure", async () => {
    render(<JobsPage />);
    await waitFor(() => expect(h.calls.length).toBe(1));
    await flush();
    expect(cards()).toBe(25);

    // The next request is abandoned by the page itself: the service answers with the marker instead of a failure.
    h.transport = async () => ({ jobs: [], totalCount: null, nextCursor: null, hasNextPage: false, aborted: true } as any);
    await act(async () => {
      h.prefs = { updatedAt: "2026-01-02T00:00:00.000Z" } as any;
      window.dispatchEvent(new Event("careermonke_preferences_updated"));
    });
    // The attempt really happened - otherwise this cell would be asserting the absence of a request it never made.
    await waitFor(() => expect(h.calls.length, "the second request was never issued, so nothing was abandoned").toBeGreaterThan(1), { timeout: 4000 });
    await flush(20);
    // The reader's list is untouched: an abandoned request is not an answer, so it may not replace what is on screen.
    expect(cards(), "an abandoned request took the reader's rows away").toBe(25);
    // And nothing is recorded: no failure block, no retry prompt over a page that was fine.
    expect(screen.queryByText(/couldn't load jobs/i), "an abandoned request painted a load failure").toBeNull();
    expect(screen.queryByRole("button", { name: /try again/i }), "an abandoned request offered a retry").toBeNull();
  }, 25000);
});
