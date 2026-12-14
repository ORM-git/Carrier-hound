// @vitest-environment jsdom
// #1657: the continuation tail belongs under cards, but with NO cards on screen it is still the only thing that can
// tell the reader the list did not simply end. A client-side filter can hide every rendered row while the server still
// reports more (and #1846's read-time dedupe keeps hasNextPage true when a page loses rows to the collapse), so the
// failed continuation must stay visible with an empty column - and the empty state must not claim there is nothing.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { fixtureJob, flush, h, installBrowserStandIns, io, page, range, resetHarness } from "./jobsHarness";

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

vi.setConfig({ testTimeout: 30000 });

import JobsPage from "@/app/jobs/page";

const USER = { id: "fx-user", email: "fixture@example.invalid" };
const jobs = (ids: number[]) => ids.map((i) => fixtureJob(i));
// The harness's own shape (excludedSkillsSummary.test.tsx), not a hand-built subset: a partial object is ignored by
// the page, the filter silently does nothing, and the test then passes without ever entering its subject.
const prefsWith = (excludedSkills: string[]) => ({
  roles: [],
  categories: [],
  employmentTypes: [],
  locations: [],
  remotePreference: "any",
  onboardingCompleted: true,
  eligibilityFilter: true,
  excludedSkills,
  updatedAt: "2026-12-13T00:00:00.000Z",
});

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/jobs");
});

function fire(match: (el: HTMLElement) => boolean) {
  for (const inst of io.instances) {
    if (inst.disconnected) continue;
    const els = inst.els.filter((el) => match(el as HTMLElement));
    if (els.length) {
      inst.cb(
        els.map((target) => ({ isIntersecting: true, target }) as unknown as IntersectionObserverEntry),
        {} as IntersectionObserver
      );
    }
  }
}

describe("a failed continuation with an empty column", () => {
  it("still tells the reader, instead of letting the list simply stop", async () => {
    h.user = USER;
    // Every fixture job carries skills: ["SQL"], so this hides every rendered row client-side while the server still
    // reports more - the shape #1846's dedupe produces when a page loses its rows to the collapse.
    h.prefs = prefsWith([]) as any;
    // A search term no fixture job matches, so the client-side filter empties the column while the server still
    // reports more rows - the #1846 shape: a page whose rows the client drops, hasNextPage still true.
    window.history.replaceState(null, "", "/jobs?location=Atlantis");
    // Page 1 keeps succeeding (a filter change refetches it), and only the continuation fails: that is the state
    // under test - rows the client drops, the server still reporting more, and the next page failing.
    h.transport = async ({ page: p }: any) => {
      if (p >= 2) throw new Error("continuation exploded");
      return page(jobs(range(1, 25)), true);
    };

    render(<JobsPage />);
    await act(async () => {
      await flush();
    });
    // The column is empty and more rows exist, so a continuation is attempted; let the reader reach the tail as well.
    await act(async () => {
      window.dispatchEvent(new WheelEvent("wheel", { deltaY: 100 }));
      fire((el) => el.dataset.testid === "jobs-load-more-sentinel");
    });
    await flush();

    // PRECONDITION. Without this the test passes for the wrong reason whenever the fixture fails to empty the column:
    // the tail renders because there are cards above it, and nothing says the state under test was never reached.
    expect(document.querySelectorAll("[data-job-id]").length, "the fixture must leave the column empty").toBe(0);
    expect(screen.queryByText(/Fixture Analyst/), "no rendered card").toBeNull();

    await waitFor(
      () => {
        expect(screen.queryByRole("alert")).not.toBeNull();
      },
      { timeout: 8000 }
    );
    expect(screen.getByRole("alert").textContent).toContain("Couldn't load more jobs.");
    // Retry is the recovery, and it is the only affordance that says the list can continue.
    expect(screen.queryByRole("button", { name: "Retry" })).not.toBeNull();
    // And the empty state must not be what the reader sees instead: that would claim there is nothing to show.
    expect(screen.queryByText(/no jobs match|No jobs found|Try a wider search/i)).toBeNull();
  });
});
