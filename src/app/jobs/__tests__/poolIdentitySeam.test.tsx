// @vitest-environment jsdom
// Measured live on build 90c9adf7, 11 Dec: signed in, /jobs?category=devops, the chips said Country: IN and
// Job type: Full-time while the pool request carried neither clause. The service keeps the saved value when the
// page sends no explicit one (feedRequestIdentity -> savedOrExplicit), so the seam to pin is what the page hands
// the request. This asserts it, and asserts the other half too: a saved chip the reader actually removed must
// still clear the value, so the two meanings of "no value on this control" stay apart.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { flush, h, installBrowserStandIns, page, range, resetHarness } from "./jobsHarness";
import { fixtureJob } from "./jobsHarness";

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

  it("carries the same resolved values on the load-ahead pages", async () => {
    // The continuation is where a drift would hide: page 1 filtered to India full-time and page 2 not, with
    // nothing on screen saying so. The load-ahead fetches pages 2 and 3 off the same identity.
    h.transport = async (opts: any) => {
      const pg = Number(opts?.page ?? 1);
      return page([fixtureJob(pg * 100 + 1)], true, 3);
    };
    render(<JobsPage />);
    await flush();
    expect(h.calls.length, "the page must ask for more than one page to test the load-ahead").toBeGreaterThan(1);
    for (const [i, call] of h.calls.entries()) {
      expect(call.countryCode, `request ${i + 1} (page ${call.page}) must carry the saved country`).toBe("IN");
      expect(call.jobType, `request ${i + 1} (page ${call.page}) must carry the saved job type`).toBe("full-time");
    }
  });

  it("carries the same resolved values on the fallback request after a failed first one", async () => {
    // The .catch() fallback is its own call site: it drops the personalisation inputs and retries. Rejecting the
    // first transport is the only way to run it - resolving an error object leaves the catch branch untouched and
    // makes the Retry button look like coverage it is not.
    let call = 0;
    h.transport = async () => {
      call += 1;
      if (call === 1) throw new Error("network");
      return page([fixtureJob(1)], false, 1);
    };
    render(<JobsPage />);
    await flush();
    expect(h.calls.length, "the fallback must issue a second request").toBeGreaterThan(1);
    const fallback = h.calls[1];
    expect(fallback.countryCode, "the fallback must carry the saved country").toBe("IN");
    expect(fallback.jobType, "the fallback must carry the saved job type").toBe("full-time");
  });
});
