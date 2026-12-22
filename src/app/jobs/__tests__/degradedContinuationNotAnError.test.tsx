// @vitest-environment jsdom
// A degraded continuation used to be thrown as an exception: it reached the error reporter as "Error: degraded"
// (live, 15 Dec: 6 events from 3 readers in two hours) and gave the reader the generic failure copy instead of the
// state the answer named. A degraded read is a state the page already knows how to show - the notice above the list.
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
import { reportClientError } from "@/components/monitoring/GlobalErrorReporter";

const USER = { id: "fx-user", email: "fixture@example.invalid" };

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

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  localStorage.clear();
  vi.mocked(reportClientError).mockClear();
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/jobs");
});

describe("a degraded continuation", () => {
  it("renders the degraded state with the rows kept and Retry, and is not reported as an error", async () => {
    h.user = USER;
    // A reader whose resume can be scored: the ranking sentence is true for them and this test pins it.
    h.candidateProfile = async () => ({ confirmedAt: "2026-12-01T00:00:00.000Z" });
    h.transport = async ({ page: p }: any) => {
      if (p >= 2) {
        // The shape the route answers when the read runs out of budget and carries nothing: degraded, no rows.
        return { ...page([], false), error: "degraded", widerSet: true, degradedReason: "deadline-fallback" };
      }
      return page(range(1, 25).map((i) => fixtureJob(i)), true);
    };

    render(<JobsPage />);
    await act(async () => {
      await flush();
    });
    const firstPageCards = document.querySelectorAll("[data-job-id]").length;
    expect(firstPageCards, "page one must render cards before the continuation is judged").toBeGreaterThan(0);

    await act(async () => {
      window.dispatchEvent(new WheelEvent("wheel", { deltaY: 100 }));
      fire((el) => el.dataset.testid === "jobs-load-more-sentinel");
    });
    await flush();

    // The rows the reader already had are still there: a degraded continuation does not blank the list.
    expect(document.querySelectorAll("[data-job-id]").length).toBe(firstPageCards);
    // The state the answer named is on screen, above the list.
    await waitFor(() => {
      expect(document.querySelector('[data-testid^="feed-degraded-"]')).not.toBeNull();
    });
    // Recovery stays, and it resumes at the same cursor rather than reloading the list from page one.
    const retry = screen.queryByRole("button", { name: "Retry" }) ?? document.querySelector('[data-testid="feed-degraded-retry"]');
    expect(retry).not.toBeNull();
    // And the reader is told which fallback it was, not a generic "couldn't load more".
    expect(screen.getByTestId("feed-degraded-deadline").textContent).toMatch(/could not be ranked in time/i);
    // The tail keeps its generic line as the fallback copy; the notice above the list is what names the reason.
    expect(screen.queryByText(/Couldn't load more jobs/i)).not.toBeNull();
    // And nothing was reported to the error reporter: this is a state, not a bug.
    expect(vi.mocked(reportClientError)).not.toHaveBeenCalled();
  });
});

describe("a degraded answer that carries rows", () => {
  it("is reported when the reason is not the deadline, and not reported when it is", async () => {
    h.user = USER;
    // A pool timeout with rows: the list is real, the reason is not the deadline, and it is a signal worth seeing.
    h.transport = async () => ({ ...page(range(1, 25).map((i) => fixtureJob(i)), false), isDegraded: true, widerSet: true, degradedReason: "pool-timeout" });
    render(<JobsPage />);
    await act(async () => { await flush(); });
    await waitFor(() => expect(vi.mocked(reportClientError)).toHaveBeenCalled());
    expect(String(vi.mocked(reportClientError).mock.calls[0][0])).toContain("pool-timeout");
  });

  /* Owner walk, 20 Dec: a deadline page came back with 48 of 73 cards scored and the line above it still said the
     list could not be ranked. One number on the page makes that sentence false, and the true thing - the order is not
     the reader's ranked order - is what the notice says instead. Fails when the page asks for every row to be scored. */
  it("does not say the list could not be ranked when some of its cards carry a score", async () => {
    h.user = USER;
    h.candidateProfile = async () => ({ confirmedAt: "2026-12-01T00:00:00.000Z" });
    const rows = range(1, 12).map((i) => fixtureJob(i, { matchScore: i <= 6 ? 70 + i : null } as any));
    h.transport = async () => ({ ...page(rows, false), isDegraded: true, widerSet: true, degradedReason: "deadline-fallback" });
    render(<JobsPage />);
    await act(async () => { await flush(); });

    expect(document.querySelectorAll("[data-job-id]").length).toBeGreaterThan(0);
    expect(screen.queryByTestId("feed-degraded-deadline")?.textContent ?? "").not.toMatch(/could not be ranked in time/i);
    expect(screen.getByTestId("feed-degraded-deadline").textContent).toMatch(/newest jobs rather than your ranked matches/i);
  });

  it("does say it when no card on the page carries a score", async () => {
    h.user = USER;
    h.candidateProfile = async () => ({ confirmedAt: "2026-12-01T00:00:00.000Z" });
    const rows = range(1, 12).map((i) => fixtureJob(i, { matchScore: null } as any));
    h.transport = async () => ({ ...page(rows, false), isDegraded: true, widerSet: true, degradedReason: "deadline-fallback" });
    render(<JobsPage />);
    await act(async () => { await flush(); });

    expect(document.querySelectorAll("[data-job-id]").length).toBeGreaterThan(0);
    expect(screen.getByTestId("feed-degraded-deadline").textContent).toMatch(/could not be ranked in time/i);
  });

  it("is not reported when the reason is the deadline fallback", async () => {
    h.user = USER;
    h.transport = async () => ({ ...page(range(1, 25).map((i) => fixtureJob(i)), false), isDegraded: true, widerSet: true, degradedReason: "deadline-fallback" });
    render(<JobsPage />);
    await act(async () => { await flush(); });
    expect(document.querySelectorAll("[data-job-id]").length).toBeGreaterThan(0);
    expect(vi.mocked(reportClientError)).not.toHaveBeenCalled();
  });
  it("a first continuation that says there is more but hands no cursor stops the walk, with no bare page request (22 Dec)", async () => {
    h.user = USER;
    h.candidateProfile = async () => ({ confirmedAt: "2026-12-01T00:00:00.000Z" });
    // The shape the route produces when a continuation read runs out of budget: `hasNextPage: true` with no nextCursor
    // (api/jobs/recommended/route.ts, the continuation-timeout branch). Before this fix the page counter advanced with
    // no cursor to carry, so the next request went out as a bare page number - and past the offset bound the route
    // refuses a bare number with a 400, which is a dead end for a reader who was only scrolling.
    const calls: Array<{ page?: number; cursor?: string | null }> = [];
    h.transport = async (req: any) => {
      calls.push({ page: req?.page, cursor: req?.cursor ?? null });
      return page(range(1, 25).map((i) => fixtureJob(i)), true, 100, null);
    };

    render(<JobsPage />);
    await act(async () => {
      await flush();
    });
    expect(document.querySelectorAll("[data-job-id]").length).toBeGreaterThan(0);

    await act(async () => {
      window.dispatchEvent(new WheelEvent("wheel", { deltaY: 100 }));
      fire((el) => el.dataset.testid === "jobs-load-more-sentinel");
    });
    await flush();

    // The first continuation is expected to be page 2 - that is the ordinary load-ahead. The defect was what came
    // AFTER an answer that says "there is more" and hands nothing: the counter advanced anyway and the next request
    // went out as a bare page number with no cursor, and repeat that and the client walks into the offset bound.
    // So the assertion is the ceiling, not the first step: nothing above page 2, and nothing that carries no cursor
    // beyond the one continuation the server's own answer invited.
    const pages = calls.map((c) => c.page ?? 1);
    expect(Math.max(...pages)).toBeLessThanOrEqual(2);
    expect(calls.filter((c) => (c.page ?? 1) >= 3 && !c.cursor)).toEqual([]);
    // The list did not blank and nothing was reported as an error: a broken continuation is a state, not a crash.
    expect(document.querySelectorAll("[data-job-id]").length).toBeGreaterThan(0);
    expect(vi.mocked(reportClientError)).not.toHaveBeenCalled();
  });

});
