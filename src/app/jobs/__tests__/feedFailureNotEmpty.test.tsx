// @vitest-environment jsdom
// A failed feed request and a real empty result both arrive as zero rows. Only one of them may tell the user
// there are no jobs: a refusal must say it could not load, and rows already on screen must never be blanked.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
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

const titlesShown = () =>
  Array.from(new Set(screen.queryAllByRole("heading", { level: 2 }).map((e) => e.textContent?.trim()).filter((t) => t?.startsWith("Fixture"))));

async function mount(url = "/jobs") {
  window.history.replaceState(null, "", url);
  render(<JobsPage />);
  await flush();
}

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/jobs");
});

describe("a failed feed is not an empty feed", () => {
  it("a refused first page says it could not load, never that there are no jobs", async () => {
    // This is exactly what a 403 from /api/jobs/search or /api/jobs/recommended returns.
    h.transport = async () => ({ jobs: [], totalCount: 0, hasNextPage: false, nextCursor: null, error: "forbidden" });
    await mount();
    expect(screen.getByTestId("search-degraded-state").textContent).toContain("Couldn't load jobs");
    expect(screen.queryByText("No positions currently found")).toBeNull();
    expect(screen.queryByText("No positions match your active filters")).toBeNull();
  });

  it("a real empty result still says there are no jobs", async () => {
    h.transport = async () => page([], false, 0);
    await mount();
    expect(screen.getByText("No positions currently found")).toBeTruthy();
    expect(screen.queryByTestId("search-degraded-state")).toBeNull();
  });

  it("a later failure does not blank the cards already on screen", async () => {
    let call = 0;
    h.transport = async () => {
      call += 1;
      if (call === 1) {
        // Page 1 succeeds and says there is more, which makes the page ask for page 2 in the background.
        return { jobs: [fixtureJob(1)], totalCount: 1, hasNextPage: true, nextCursor: null };
      }
      return { jobs: [], totalCount: 0, hasNextPage: false, nextCursor: null, error: "forbidden" };
    };
    await mount();
    await flush(40);
    expect(call).toBeGreaterThan(1);
    expect(titlesShown()).toEqual(["Fixture Analyst 1"]);
  });

  it("a partial answer that carried rows renders the rows, not the error block", async () => {
    h.transport = async () => ({
      jobs: [fixtureJob(2)],
      totalCount: 1,
      hasNextPage: false,
      nextCursor: null,
      error: "degraded",
    });
    await mount();
    expect(titlesShown()).toEqual(["Fixture Analyst 2"]);
    expect(screen.queryByTestId("search-degraded-state")).toBeNull();
  });

  it("a degraded page that carried rows renders the rows, not the error block", async () => {
    // The service's real shape: a degraded answer still carries its rows (service.ts sets isDegraded with rows),
    // and its own comment says a degraded full page renders as a normal list. Rows decide.
    h.transport = async () => ({
      jobs: [fixtureJob(1), fixtureJob(2), fixtureJob(3)],
      totalCount: 3,
      hasNextPage: false,
      nextCursor: null,
      isDegraded: true,
      error: "degraded",
    });
    await mount();
    expect(titlesShown()).toHaveLength(3);
    expect(screen.queryByTestId("search-degraded-state")).toBeNull();
  });
});
