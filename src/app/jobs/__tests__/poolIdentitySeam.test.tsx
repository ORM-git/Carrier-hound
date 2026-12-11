// @vitest-environment jsdom
// Measured live on build 90c9adf7, 11 Dec: signed in, /jobs?category=devops, the chips said Country: IN and
// Job type: Full-time while the pool request carried neither clause. The service keeps the saved value when the
// page sends no explicit one (feedRequestIdentity -> savedOrExplicit), so the seam to pin is what the page hands
// the request. This asserts it, and asserts the other half too: a saved chip the reader actually removed must
// still clear the value, so the two meanings of "no value on this control" stay apart.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { flush, h, installBrowserStandIns, page, resetHarness } from "./jobsHarness";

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

const USER = { id: "seam-user", email: "fixture@example.invalid" };
const SAVED = {
  countryCode: "IN",
  country: "India",
  employmentTypes: ["full-time"],
  remotePreference: "any",
  roles: ["Full-Stack Developer"],
  categories: ["engineering"],
  experienceLevel: "mid",
  updatedAt: "2026-12-10T09:59:54.201+00:00",
} as any;

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  localStorage.clear();
  h.user = USER;
  h.isPro = true;
  h.prefs = SAVED;
  h.transport = async () => page([], false, 0);
  window.history.replaceState(null, "", "/jobs?category=devops");
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/jobs");
});

describe("the identity the page hands the feed request", () => {
  it("carries the saved country and job type when the reader has not touched those controls", async () => {
    render(<JobsPage />);
    await flush();
    expect(h.calls.length).toBeGreaterThan(0);
    const first = h.calls[0];
    expect(first.countryCode, "the request must ask for the saved country, not nothing").toBe("IN");
    expect(first.jobType, "the request must ask for the saved job type, not nothing").toBe("full-time");
  });

  it("still sends an explicit clear when the reader removed a saved value", async () => {
    // The other meaning of "no value on this control": the reader cleared it. The page already turns that into
    // "all" (the value the route and the pool read as "no constraint"), and the fix above must not swallow it.
    window.history.replaceState(null, "", "/jobs?category=devops&country=all");
    render(<JobsPage />);
    await flush();
    expect(h.calls.length).toBeGreaterThan(0);
    expect(h.calls[0].countryCode, "an explicit clear must reach the request as an explicit clear").toBe("all");
  });
});
