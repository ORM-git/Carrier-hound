// @vitest-environment jsdom
// Keeper, 15 Dec, live on build 1c8bd23ec10d: 398 unique cards, then a 503, then "Couldn't load more jobs." and a
// Retry that issued page=19 with the held cursor and came back 200 with 25 fresh rows - and added no card. Three
// presses, no growth. This reproduces that sequence in the harness to find which branch drops the good answer.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { deferred, fixtureJob, flush, installBrowserStandIns, page, range, resetHarness, h } from "./jobsHarness";

vi.mock("@/lib/jobs/service", async () => (await import("./jobsHarness")).jobsServiceMock());
vi.mock("@/lib/auth/session", async () => (await import("./jobsHarness")).sessionMock());
vi.mock("@/lib/billing/subscription", async () => (await import("./jobsHarness")).billingMock());
vi.mock("@/lib/tracker/storage", async () => (await import("./jobsHarness")).trackerMock());
vi.mock("@/lib/resume/storage", async () => (await import("./jobsHarness")).resumeStorageMock());
vi.mock("next/navigation", async () => (await import("./jobsHarness")).navigationMock());

import JobsPage from "@/app/jobs/page";

const jobs = (ids: number[]) => ids.map((i) => fixtureJob(i));
const cards = () => document.querySelectorAll("[data-job-id]").length;
const idle = () => waitFor(() => expect(screen.queryByText("Loading Positions...")).toBeNull(), { timeout: 10000 });

vi.setConfig({ testTimeout: 60000 });
beforeAll(() => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co",
    NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon-fake",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    NEXT_PUBLIC_BILLING_ENABLED: "true",
    __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
  });
  installBrowserStandIns();
});
beforeEach(() => { resetHarness(); localStorage.clear(); sessionStorage.clear(); });
afterEach(() => { cleanup(); window.history.replaceState(null, "", "/jobs"); });

describe("a retry after a 503 must be able to succeed", () => {
  it("adds the rows a retry at the held cursor brings back", async () => {
    h.desktop = true;
    let failedOnce = false;
    h.transport = async ({ cursor }: any) => {
      if (!cursor) return { ...page(jobs(range(1, 25)), true), nextCursor: "c1" };
      if (cursor === "c1" && !failedOnce) {
        failedOnce = true;
        // The shape the route answers a 503 with, as getLiveJobs hands it to the page.
        return { jobs: [], totalCount: null, hasNextPage: false, nextCursor: null, error: "degraded", failureReason: "rate-limited" } as any;
      }
      const base = cursor === "c1" ? 26 : 51;
      return { ...page(jobs(range(base, base + 24)), true), nextCursor: cursor === "c1" ? "c2" : "c3" };
    };
    window.history.replaceState(null, "", "/jobs");
    render(<JobsPage />);
    await flush();
    await idle();

    await act(async () => { window.dispatchEvent(new WheelEvent("wheel", { deltaY: 100 })); });
    await flush(20);
    await idle();

    const retry = screen.queryByRole("button", { name: /Retry|Load More Verified Positions/ });
    expect(retry, "an error must leave a control that can ask again").not.toBeNull();
    const before = cards();
    const callsBefore = h.calls.length;
    fireEvent.click(retry!);
    await flush(20);
    await idle();
    // The retry asked, and the rows it got back are on screen.
    expect(h.calls.length).toBeGreaterThan(callsBefore);
    // It re-asked the cursor it held, not page one.
    expect(h.calls.slice(callsBefore).some((c: any) => c.cursor === "c1")).toBe(true);
    expect(cards()).toBeGreaterThan(before);
  });

  it("does not call a slow pool an outage when the answer is degraded with no rows", async () => {
    // Keeper, 15 Dec, live: 398 cards, then 200 + degraded + zero rows, and the page said "Couldn't load more jobs."
    // A pool that ran out of budget is not a failure and not the end of the list.
    h.desktop = true;
    let degradedOnce = false;
    h.transport = async ({ cursor }: any) => {
      if (!cursor) return { ...page(jobs(range(1, 25)), true), nextCursor: "c1" };
      if (!degradedOnce) {
        degradedOnce = true;
        return { jobs: [], totalCount: null, nextCursor: null, hasNextPage: false, isDegraded: true, degradedReason: "pool-timeout" } as any;
      }
      return { ...page(jobs(range(26, 50)), true), nextCursor: "c2" };
    };
    window.history.replaceState(null, "", "/jobs");
    render(<JobsPage />);
    await flush();
    await idle();
    await act(async () => { window.dispatchEvent(new WheelEvent("wheel", { deltaY: 100 })); });
    await flush(20);
    await idle();

    expect(screen.queryByText(/Couldn't load more jobs/i)).toBeNull();
    expect(cards()).toBeGreaterThan(0);
    const control = screen.queryByRole("button", { name: /Retry|Load More Verified Positions/ });
    expect(control, "a slow pool leaves a way forward").not.toBeNull();
    const before = cards();
    fireEvent.click(control!);
    await flush(20);
    await idle();
    expect(cards()).toBeGreaterThan(before);
  });

  it("shows a loading state while the retry is in flight, so the press is not silent", async () => {
    // Main, 15 Dec: a control that asks again with no feedback is its own small failure. The tail must say it is
    // working for as long as the request is out.
    h.desktop = true;
    let degradedOnce = false;
    const held = deferred<any>();
    h.transport = async ({ cursor }: any) => {
      if (!cursor) return { ...page(jobs(range(1, 25)), true), nextCursor: "c1" };
      if (!degradedOnce) {
        degradedOnce = true;
        return { jobs: [], totalCount: null, nextCursor: null, hasNextPage: false, isDegraded: true, degradedReason: "pool-timeout" } as any;
      }
      return held.promise;
    };
    window.history.replaceState(null, "", "/jobs");
    render(<JobsPage />);
    await flush();
    await idle();
    await act(async () => { window.dispatchEvent(new WheelEvent("wheel", { deltaY: 100 })); });
    await flush(20);
    await idle();

    const control = screen.queryByRole("button", { name: /Retry|Load More Verified Positions/ });
    expect(control).not.toBeNull();
    fireEvent.click(control!);
    await flush(5);
    // While the request is out, the tail says so (and the button is not offered as a live button).
    expect(screen.queryByText("Loading Positions...")).not.toBeNull();
    await act(async () => { held.resolve({ ...page(jobs(range(26, 50)), true), nextCursor: "c2" }); });
    await flush(20);
    await idle();
    expect(cards()).toBeGreaterThan(25);
  });
});
