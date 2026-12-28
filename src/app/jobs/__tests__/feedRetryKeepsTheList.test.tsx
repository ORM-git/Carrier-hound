// @vitest-environment jsdom
// Row 250: a press on Retry brings the feed back, or leaves the list that is there. It never takes the list away. And
// feed_impression, which is how a press is judged on a live build, counts an answer and not the rows it found on screen.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { deferred, fixtureJob, flush, h, installBrowserStandIns, page, range, resetHarness } from "./jobsHarness";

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

const jobs = (from: number, to: number) => range(from, to).map((i) => ({ ...fixtureJob(i), location: "Austin, TX, United States", country: "US", country_code: "US", countryCode: "US" }) as any);
const failed = (o = {}) => ({ jobs: [], totalCount: null, nextCursor: null, hasNextPage: false, isDegraded: true, error: "degraded", ...o }) as any;
// A list the server served from its fallback: real rows, a cursor, and the notice that carries "Try again".
const fallback = () => ({ ...page(jobs(1, 30), true), nextCursor: "c1", isDegraded: true, widerSet: true, degradedReason: "pool-timeout" }) as any;
const cards = () => document.querySelectorAll("[data-job-id]").length;
const impressions = () => ph.phCapture.mock.calls.filter(([e]) => e === "feed_impression").map(([, p]) => (p as any).card_count);
const press = async (name: RegExp) => { fireEvent.click(screen.getByRole("button", { name })); await flush(20); };
const load = async (transport: any) => { h.transport = transport; render(<JobsPage />); await flush(20); };
const pickCountry = async () => {
  fireEvent.click(screen.getByRole("button", { name: /^Location filter:/ }));
  await flush();
  fireEvent.click(screen.getAllByRole("radio")[0]);
  await press(/^Confirm$/);
};

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  localStorage.clear();
  sessionStorage.clear();
  ph.phCapture.mockReset();
  h.user = { id: "fx-pro", email: "pro@example.invalid" };
  h.isPro = true;
  h.desktop = true;
});
afterEach(() => { cleanup(); window.history.replaceState(null, "", "/jobs"); });

describe("a press on Retry", () => {
  it.each([
    ["a failed request", failed()],
    ["the deadline", failed({ degradedReason: "deadline-empty" })],
    ["a slow pool", failed({ error: undefined, degradedReason: "pool-timeout" })],
  ])("keeps the list, and the control, when it fails again (%s)", async (_name, answer) => {
    await load(async ({ cursor }: any) => (cursor ? new Promise(() => {}) : fallback()));
    h.transport = async () => answer;
    await press(/^Try again/);
    expect(cards()).toBe(30);
    expect(screen.queryByText("No positions currently found")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Try again/ })).not.toBeNull();
  }, 30000);

  it("after a press that failed, the list goes on from the place it held", async () => {
    await load(async ({ cursor }: any) => (cursor ? failed() : fallback()));
    h.transport = async ({ cursor }: any) => (cursor ? { ...page(jobs(31, 55), false), nextCursor: null } : failed());
    await press(/^Try again/);
    await press(/^(Retry|Load More Positions)$/);
    expect(h.calls.at(-1)).toMatchObject({ cursor: "c1" });
    expect(cards()).toBe(55);
  }, 30000);

  it("shows the failure card again, not an empty market, when the rows on screen answered another filter", async () => {
    await load(async () => page(jobs(1, 5), false));
    h.transport = async () => { throw new Error("offline"); };
    await pickCountry();
    h.transport = async () => failed();
    await press(/^Retry$/);
    expect(screen.queryByTestId("search-degraded-state")).not.toBeNull();
    expect(screen.queryByText("No positions currently found")).toBeNull();
  }, 30000);

  it("shows the search deadline notice and a working Retry, not a no-results screen", async () => {
    await load(async () => failed({ failureReason: "search-deadline", degradedReason: "deadline-search-unavailable" }));
    expect(screen.getByTestId("feed-failure-copy").textContent).toBe("This search took too long to return matching jobs. Try again.");
    expect(screen.queryByText("No positions currently found")).toBeNull();
    expect(cards()).toBe(0);
    h.transport = async () => page(jobs(1, 1), false);
    await press(/^Retry$/);
    expect(cards()).toBe(1);
    expect(screen.queryByTestId("feed-failure-copy")).toBeNull();
  });

  it("brings the list back from the failure card with one press", async () => {
    await load(async () => failed());
    h.transport = async () => page(jobs(1, 3), false);
    await press(/^Retry$/);
    expect([cards(), impressions()]).toEqual([3, [3]]);
  }, 30000);
});

describe("feed_impression counts an answer", () => {
  it("not the press: it fires when the answer lands, with the answer's own cards", async () => {
    await load(async ({ cursor }: any) => (cursor ? new Promise(() => {}) : fallback()));
    expect(impressions()).toEqual([30]);
    const answer = deferred<any>();
    h.transport = () => answer.promise;
    await press(/^Try again/);
    expect(impressions()).toEqual([30]);
    answer.resolve(page(jobs(101, 107), false));
    await flush(20);
    expect(impressions()).toEqual([30, 7]);
  }, 30000);

  it("not the old rows under a filter whose request failed", async () => {
    await load(async () => page(jobs(1, 5), false));
    h.transport = async () => failed();
    await pickCountry();
    expect(impressions()).toEqual([5]);
  }, 30000);
});
