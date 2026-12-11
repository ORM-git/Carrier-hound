// @vitest-environment jsdom
// The gate test next door (feedBootstrapGate.test.tsx) asserts one thing: page 1 is issued on the deadline even when
// the preferences read never settles. Nothing covered what happens to the ROWS when that read lands afterwards, which
// is why this shipped green: with NEXT_PUBLIC_ENFORCE_SAVED_FEED_CONSTRAINTS on (production) the deadline request
// carries no preferences, so its page was built without the reader's saved constraints. When they arrive the feed
// re-keys for a visible key that really did change, #1640's "same query keeps the rows" rule does not apply, and the
// column blanked to skeletons for the whole of the re-keyed request - measured at 19s in the field, 0 cards and 30
// skeleton nodes on the screenshot.
//
// The fix keeps those rows while the constrained page is in flight and swaps them when it answers. The rows can
// include jobs the constraints exclude, so the window is bounded: the answer, an error, or PROVISIONAL_ROWS_MAX_MS.
// The last case here is the one that keeps the fix honest - a preference change the reader made on a page that
// already had their preferences must still clear the column.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";

// Read at module load by the page, so it has to be set before the import below is evaluated.
vi.hoisted(() => {
  process.env.JOBS_PROVISIONAL_ROWS_MS = "800";
});

import { deferred, fixtureJob, flush, h, installBrowserStandIns, page, resetHarness } from "./jobsHarness";
import { FEED_BOOTSTRAP_GATE_MS } from "@/lib/jobs/feedBootstrapGate";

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

const USER = { id: "gate-user", email: "fixture@example.invalid" };
const cards = () =>
  Array.from(
    new Set(
      screen
        .queryAllByRole("heading", { level: 2 })
        .map((e) => e.textContent?.trim())
        .filter((t) => t?.startsWith("Fixture"))
    )
  );
const skeleton = () => Boolean(screen.queryByTestId("jobs-skeleton-list"));

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  localStorage.clear();
  window.history.replaceState(null, "", "/jobs");
  // Production has the saved feed constraints enforced; without this the deadline page and the landing page are the
  // same query and there is nothing to reproduce.
  process.env.NEXT_PUBLIC_ENFORCE_SAVED_FEED_CONSTRAINTS = "true";
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  window.history.replaceState(null, "", "/jobs");
  delete process.env.NEXT_PUBLIC_ENFORCE_SAVED_FEED_CONSTRAINTS;
});

describe("the saved constraints that land after the gate deadline", () => {
  it("keeps the reader's rows while the constrained page is in flight, then swaps them", async () => {
    vi.useFakeTimers();
    h.user = USER;
    h.isPro = true;
    const prefs = deferred<any>();
    h.prefs = prefs.promise as any;
    const constrained = deferred<any>();
    let n = 0;
    h.transport = async () => {
      n += 1;
      if (n === 1) return page([fixtureJob(1), fixtureJob(2), fixtureJob(3)], false, 3);
      return constrained.promise as any;
    };

    render(<JobsPage />);
    await flush();
    await act(async () => {
      vi.advanceTimersByTime(FEED_BOOTSTRAP_GATE_MS + 50);
    });
    await flush();
    expect(cards().length).toBe(3);
    expect(skeleton()).toBe(false);

    // The delayed preferences read lands. The feed re-keys (it must: the first page was built without them) but the
    // column keeps what the reader is looking at instead of dropping to skeletons.
    prefs.resolve({ excludedCompanies: ["Acme"], updatedAt: "2026-12-11T00:00:00.000Z" });
    await flush();
    expect(h.calls.length).toBe(2);
    expect(cards().length).toBe(3);
    expect(skeleton()).toBe(false);

    // The constrained page answers and replaces them.
    constrained.resolve(page([fixtureJob(1), fixtureJob(2)], false, 2));
    await flush();
    expect(cards().length).toBe(2);
    expect(skeleton()).toBe(false);
  });

  it("stops holding the rows if the constrained page never answers", async () => {
    vi.useFakeTimers();
    h.user = USER;
    h.isPro = true;
    const prefs = deferred<any>();
    h.prefs = prefs.promise as any;
    let n = 0;
    h.transport = async () => {
      n += 1;
      if (n === 1) return page([fixtureJob(1), fixtureJob(2), fixtureJob(3)], false, 3);
      return new Promise(() => {}) as any;
    };

    render(<JobsPage />);
    await flush();
    await act(async () => {
      vi.advanceTimersByTime(FEED_BOOTSTRAP_GATE_MS + 50);
    });
    await flush();
    expect(cards().length).toBe(3);

    prefs.resolve({ excludedCompanies: ["Acme"], updatedAt: "2026-12-11T00:00:00.000Z" });
    await flush();
    // Still holding the rows, because the constrained request is only just in flight.
    expect(cards().length).toBe(3);
    expect(skeleton()).toBe(false);

    // The provisional window is bounded: a request that never answers cannot leave pre-constraint rows on screen.
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
    await flush();
    expect(skeleton()).toBe(true);
  });

  it("still clears the column for a preference change the reader made on a loaded page", async () => {
    vi.useFakeTimers();
    h.user = USER;
    h.isPro = true;
    // Preferences are already known when the first request runs, so this is not the deadline path.
    h.prefs = { excludedCompanies: ["Acme"], updatedAt: "2026-12-11T00:00:00.000Z" } as any;
    const changed = deferred<any>();
    let n = 0;
    h.transport = async () => {
      n += 1;
      if (n === 1) return page([fixtureJob(1), fixtureJob(2), fixtureJob(3)], false, 3);
      return changed.promise as any;
    };

    render(<JobsPage />);
    await flush();
    await act(async () => {
      vi.advanceTimersByTime(FEED_BOOTSTRAP_GATE_MS + 50);
    });
    await flush();
    expect(cards().length).toBe(3);

    // The reader saves a different constraint. That is a query they changed, so the list is allowed to respond.
    h.prefs = { excludedCompanies: ["Acme", "Globex"], updatedAt: "2026-12-11T01:00:00.000Z" } as any;
    await act(async () => {
      window.dispatchEvent(new Event("careermonke_preferences_updated"));
    });
    await flush();

    expect(h.calls.length).toBe(2);
    expect(skeleton()).toBe(true);
    expect(cards().length).toBe(0);
  });
});
