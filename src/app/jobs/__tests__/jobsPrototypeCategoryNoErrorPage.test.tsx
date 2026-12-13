// @vitest-environment jsdom
// Owner, 13 Dec: a signed-in Pro reader must not be able to reach an error page anywhere on the feed.
//
// A category value travels in the URL (?category=...), and it is rendered back to the reader as a filter chip through
// jobFunctionLabel. That lookup was `LABELS[value] || value`, and two values a URL can carry made it return an
// OBJECT: a prototype key ("__proto__", "constructor" resolve through the prototype chain to Object.prototype) and,
// on the wire path, anything that is not a string. An object rendered as a React child throws, and a throw under
// /jobs reaches the route's error boundary: the whole page becomes "Unable to load jobs" - tabs, filters and every
// card with it. This mounts the real page at that URL and proves the page renders.
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { flush, fixtureJob, h, installBrowserStandIns, page, resetHarness } from "./jobsHarness";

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

const JOBS = [fixtureJob(1), fixtureJob(2)];

beforeEach(() => {
  installBrowserStandIns();
  resetHarness();
  h.user = { id: "fx-pro", email: "pro@example.invalid" };
  h.isPro = true;
  h.transport = async () => page(JOBS, false, JOBS.length);
});

afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/jobs");
});

const errorPageShown = () =>
  Boolean(screen.queryByText(/Unable to load jobs/i) || screen.queryByText(/Something went wrong/i));

describe("a category value that is a prototype key cannot become an error page", () => {
  it("renders the feed at ?category=__proto__ instead of the route's error page", async () => {
    window.history.replaceState(null, "", "/jobs?category=__proto__");
    render(<JobsPage />);
    await flush();

    expect(errorPageShown()).toBe(false);
    // The reader's choice is still shown, as the literal value they asked for - never an object.
    expect(await screen.findAllByTestId("job-card")).toHaveLength(JOBS.length);
  });

  it("renders the feed at ?category=constructor", async () => {
    window.history.replaceState(null, "", "/jobs?category=constructor");
    render(<JobsPage />);
    await flush();

    expect(errorPageShown()).toBe(false);
    expect(await screen.findAllByTestId("job-card")).toHaveLength(JOBS.length);
  });
});
