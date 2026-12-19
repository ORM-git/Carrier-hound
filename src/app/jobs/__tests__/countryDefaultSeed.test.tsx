// @vitest-environment jsdom
// Owner, 19 Dec 2026, 12:25: "Kardoo india". A reader who picks no country reads India - and the request says so, not
// just the control, because a filter applied without being sent is a filter that does nothing.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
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

async function mount(url: string) {
  window.history.replaceState(null, "", url);
  render(<JobsPage />);
  await act(async () => { await flush(); });
  await act(async () => { await flush(); });
}

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  h.desktop = true;
  h.isPro = true;
  localStorage.clear();
  sessionStorage.clear();
  h.user = { id: "country-default-user", email: "fixture@example.invalid" };
  h.transport = async () => page([fixtureJob(1)], false, 1);
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/jobs");
});

describe("a reader who picks no country reads India", () => {
  it("sends India when nothing names a country", async () => {
    h.prefs = {} as any;
    const seen: any[] = [];
    h.transport = async (opts: any) => { seen.push(opts); return page([fixtureJob(1)], false, 1); };

    await mount("/jobs");

    expect(String(seen[seen.length - 1]?.countryCode)).toBe("IN");
  });

  it("keeps a country the request names", async () => {
    h.prefs = {} as any;
    const seen: any[] = [];
    h.transport = async (opts: any) => { seen.push(opts); return page([fixtureJob(1)], false, 1); };

    await mount("/jobs?country=US");

    expect(String(seen[seen.length - 1]?.countryCode)).toBe("US");
  });

  it("keeps a country the account saved, and does not send the default over it", async () => {
    h.prefs = { countryCode: "US" } as any;
    const seen: any[] = [];
    h.transport = async (opts: any) => { seen.push(opts); return page([fixtureJob(1)], false, 1); };

    await mount("/jobs");

    expect(String(seen[seen.length - 1]?.countryCode || "")).not.toBe("IN");
  });
});
