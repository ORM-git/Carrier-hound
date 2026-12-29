// @vitest-environment jsdom
// A2 and A3: a 503 that names the read it could not complete must say which read that was. Today the card told every
// one of them "a temporary issue querying the jobs directory" - a claim about the data for a failure in a preference
// read - and a failure that arrived while cards were already on screen had to keep them and say the same name.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import type { FeedFailureReason } from "@/lib/jobs/feedFailureReason";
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

const USER = { id: "fx-pro", email: "pro@example.invalid" };
const jobs = (ids: number[]) => ids.map((i) => fixtureJob(i));
const failed = (failureReason: FeedFailureReason) => ({
  jobs: [],
  totalCount: null,
  nextCursor: null,
  hasNextPage: false,
  isDegraded: true,
  error: "degraded",
  failureReason,
});

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  localStorage.clear();
  window.history.replaceState(null, "", "/jobs");
  h.user = USER;
  h.isPro = true;
});
afterEach(() => cleanup());

describe("a failure that names the read it could not complete", () => {
  it("names the company filter on the card instead of the jobs directory", async () => {
    h.transport = async () => failed("company-preferences");
    render(<JobsPage />);
    await flush();

    await waitFor(() => expect(screen.queryByTestId("search-degraded-state")).toBeTruthy(), { timeout: 8000 });
    const copy = screen.getByTestId("feed-failure-copy").textContent || "";
    expect(copy).toContain("saved company filter");
    expect(copy).not.toContain("jobs directory");
    // The card keeps its Retry: the same request, asked again.
    expect(screen.queryByRole("button", { name: /Retry/ })).not.toBeNull();
  }, 20000);

  it("names the experience filter when that is the read that failed", async () => {
    h.transport = async () => failed("experience-years");
    render(<JobsPage />);
    await flush();

    await waitFor(() => expect(screen.queryByTestId("feed-failure-copy")).toBeTruthy(), { timeout: 8000 });
    expect(screen.getByTestId("feed-failure-copy").textContent || "").toContain("experience filter");
  }, 20000);

  it("keeps the rows already drawn and names the read in the tail when a later page fails", async () => {
    h.transport = async ({ page: p }: any) => {
      if (p >= 2) return failed("company-preferences");
      return page(jobs(range(1, 25)), true);
    };
    render(<JobsPage />);
    await flush();
    await waitFor(() => expect(document.querySelectorAll("[data-job-id]").length).toBeGreaterThanOrEqual(25));

    // The chain reaches page 2 on its own, which fails with the named read.
    await flush();
    await flush();

    // Nothing was cleared, and the block that replaces a list never appears over rows we still have.
    expect(document.querySelectorAll("[data-job-id]").length).toBeGreaterThanOrEqual(25);
    expect(screen.queryByTestId("search-degraded-state")).toBeNull();
    const alert = screen.getByRole("alert");
    expect(alert.textContent || "").toContain("saved company filter");
    expect(alert.textContent || "").toContain("next page did not load");
    expect(alert.textContent || "").not.toContain("jobs directory");
  }, 20000);

  it("still says the plain continuation sentence for an unnamed failure", async () => {
    h.transport = async ({ page: p }: any) => {
      if (p >= 2) return { jobs: [], totalCount: null, nextCursor: null, hasNextPage: false, error: "boom" };
      return page(jobs(range(1, 25)), true);
    };
    render(<JobsPage />);
    await flush();
    await waitFor(() => expect(document.querySelectorAll("[data-job-id]").length).toBeGreaterThanOrEqual(25));
    await flush();
    await flush();

    expect(screen.getByRole("alert").textContent || "").toContain("Couldn't load more jobs.");
  }, 20000);
});

describe("a deadline read that timed out is not the same failure as an empty one (27 Dec)", () => {
  const timedOut = {
    jobs: [],
    totalCount: null,
    nextCursor: null,
    hasNextPage: false,
    isDegraded: true,
    error: "degraded",
    degradedReason: "deadline-read-timeout",
  };

  it("names the wait rather than the jobs directory, and keeps the Retry", async () => {
    // The reason is new and the copy is not: a read that never returned is still a wait, and waiting again is the one
    // action that can change it. Without the mapping this fell through to "a temporary issue querying the jobs
    // directory" - a claim about the data, for a read that never looked.
    window.history.replaceState(null, "", "/jobs?location=Toronto&country=CA");
    h.transport = async () => timedOut;
    render(<JobsPage />);
    await flush();

    await waitFor(() => expect(screen.queryByTestId("search-degraded-state")).toBeTruthy(), { timeout: 8000 });
    const copy = screen.getByTestId("feed-failure-copy").textContent || "";
    expect(copy).toContain("taking too long to search");
    expect(copy).not.toContain("temporary issue");
    // Unlike a pool timeout with nothing to serve, this one clears by itself, so the Retry stays.
    expect(screen.queryByRole("button", { name: /Retry/ })).not.toBeNull();
  }, 20000);
});

describe("a pool timeout with nothing to serve says so instead of asking for a retry (17 Dec)", () => {
  const poolEmpty = {
    jobs: [],
    totalCount: null,
    nextCursor: null,
    hasNextPage: false,
    isDegraded: true,
    error: "degraded",
    degradedReason: "pool-timeout-empty",
  };

  it("replaces the temporary-issue sentence and the Retry with the truthful one and Reset", async () => {
    // Measured live 17 Dec: /jobs?location=San Francisco&country=US with a saved full-time preference answered 503
    // pool-timeout-empty, and the card blamed "a temporary issue querying the jobs directory" and offered a retry
    // that spends the same budget on the same filters.
    window.history.replaceState(null, "", "/jobs?location=San%20Francisco&country=US");
    h.transport = async () => poolEmpty;
    render(<JobsPage />);
    await flush();

    await waitFor(() => expect(screen.queryByTestId("search-degraded-state")).toBeTruthy(), { timeout: 8000 });
    const copy = screen.getByTestId("feed-failure-copy").textContent || "";
    expect(copy).toContain("taking too long to search");
    expect(copy).not.toContain("temporary issue");
    expect(screen.queryByRole("button", { name: /Retry/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Reset active filters/ })).not.toBeNull();
  }, 20000);

  it("keeps the Retry when there is no filter to clear", async () => {
    // With nothing set, re-asking is the only action left; a Reset here would be a dead control.
    window.history.replaceState(null, "", "/jobs");
    h.transport = async () => poolEmpty;
    render(<JobsPage />);
    await flush();

    await waitFor(() => expect(screen.queryByTestId("search-degraded-state")).toBeTruthy(), { timeout: 8000 });
    expect(screen.queryByRole("button", { name: /Retry/ })).not.toBeNull();
    expect(screen.queryByRole("button", { name: /Reset active filters/ })).toBeNull();
  }, 20000);
});

describe("the bad-request reason is one rule in one place", () => {
  // The helper the page calls at its set-site, asserted on its own so it is not a documented export nobody exercises.
  it("names exactly the answer a 400 gives, and nothing else", async () => {
    const { isBadRequest } = await import("@/lib/jobs/feedFailureReason");
    expect(isBadRequest("bad-request")).toBe(true);
    expect(isBadRequest("forbidden")).toBe(false);
    expect(isBadRequest("unknown-category")).toBe(false);
    expect(isBadRequest(null)).toBe(false);
    expect(isBadRequest(undefined)).toBe(false);
  });
});

describe("a caller error keeps the card and loses the retry that cannot work", () => {
  // 29 Dec 2026. A 400 means the request the page built is malformed; the service answers it once, without a retry
  // (feedCallerErrorOneRequest), because the same request fails identically every time. The card used to say "a
  // temporary issue querying the jobs directory" and offer a Retry anyway - a claim about our data for a request we
  // will never accept, and a control guaranteed to fail. Both are gone; the card itself stays.
  it("a 400 the page sent by mistake draws the card without a Retry or a temporary-issue sentence", async () => {
    h.transport = async () => ({ jobs: [], totalCount: null, nextCursor: null, hasNextPage: false, error: "bad-request" });
    render(<JobsPage />);
    await flush();

    await waitFor(() => expect(screen.queryByTestId("search-degraded-state")).toBeTruthy(), { timeout: 8000 });
    expect(screen.queryByText(/temporary issue querying the jobs directory/)).toBeNull();
    expect(screen.queryByRole("button", { name: /Retry/ })).toBeNull();
  }, 20000);

  it("offers the control that can change the answer when the reader has filters", async () => {
    // The same swap the pool-timeout card makes: the empty state's own Reset control in the slot the Retry had.
    window.history.replaceState(null, "", "/jobs?location=San%20Francisco");
    h.transport = async () => ({ jobs: [], totalCount: null, nextCursor: null, hasNextPage: false, error: "bad-request" });
    render(<JobsPage />);
    await flush();

    await waitFor(() => expect(screen.queryByTestId("search-degraded-state")).toBeTruthy(), { timeout: 8000 });
    expect(screen.queryByRole("button", { name: /Reset active filters/ })).not.toBeNull();
    expect(screen.queryByRole("button", { name: /Retry/ })).toBeNull();
  }, 20000);
});

/**
 * 25 Dec 2026, measured live on build b9214b2b, Pro session: a pill plus a saved industry answered 503
 * JOB_FUNCTION_FILTER_UNAVAILABLE, and the card said "We encountered a temporary issue querying the jobs directory.
 * Please try again." followed by "Try adjusting your country filter to view more opportunities." Both halves are wrong:
 * the answer is deterministic, and the country filter is not part of the conflict - the sidebar beside it showed
 * "Industry (saved) Cyber Security" and "Sales Manager", the two filters that actually conflicted.
 *
 * The control cell matters as much as the first: with the same active filter and a different reason the advice line is
 * still there, so the first cell cannot pass by the advice simply never rendering.
 */
describe("the pair the feed cannot serve names both filters", () => {
  it("names the job function and the industry, and drops the country advice", async () => {
    window.history.replaceState(null, "", "/jobs?location=San%20Francisco");
    h.transport = async () => failed("job-function-filter");
    render(<JobsPage />);
    await flush();

    await waitFor(() => expect(screen.queryByTestId("search-degraded-state")).toBeTruthy(), { timeout: 8000 });
    const copy = screen.getByTestId("feed-failure-copy").textContent || "";
    expect(copy).toContain("job function");
    expect(copy).toContain("industry filter");
    expect(copy).toContain("Drop one");
    expect(copy).not.toContain("jobs directory");
    // The line that sent the reader to the country filter is gone for this reason.
    expect(screen.queryByTestId("feed-degraded-advice")).toBeNull();
    // Retry stays: it costs nothing and the pair may be edited in another tab.
    expect(screen.queryByRole("button", { name: /Retry/ })).not.toBeNull();
  }, 20000);

  it("keeps the advice line for a failure that is not the pair", async () => {
    window.history.replaceState(null, "", "/jobs?location=San%20Francisco");
    h.transport = async () => failed("company-preferences");
    render(<JobsPage />);
    await flush();

    await waitFor(() => expect(screen.queryByTestId("feed-failure-copy")).toBeTruthy(), { timeout: 8000 });
    expect(screen.queryByTestId("feed-degraded-advice")).not.toBeNull();
  }, 20000);
});
