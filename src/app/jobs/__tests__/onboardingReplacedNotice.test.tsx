// @vitest-environment jsdom
// Row 407 (26 Dec 2026): a finished account that asked for the setup page landed on the feed with a category applied,
// and nothing said that the page it asked for was replaced.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { fixtureJob, flush, h, installBrowserStandIns, resetHarness } from "./jobsHarness";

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

const flushAll = async () => { for (let i = 0; i < 4; i++) await act(async () => { await flush(); }); };
const notice = () => screen.queryByTestId("onboarding-replaced-notice")?.textContent ?? null;
const drop = (name: string) => { document.cookie = `${name}=; max-age=0; path=/`; };

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  localStorage.clear();
  window.history.replaceState(null, "", "/jobs");
  h.user = { id: "fx-replaced-user", email: "fixture@example.invalid" };
  h.transport = async () => ({ jobs: [fixtureJob(1)], totalCount: 1, hasNextPage: false, nextCursor: null }) as any;
});
afterEach(() => { cleanup(); drop("cm_onb_replaced"); drop("cm_demo_category"); });

describe("the feed that replaced the setup page", () => {
  it("says that setup is finished and names the category it applied, for this arrival only", async () => {
    document.cookie = "cm_onb_replaced=1; path=/";
    document.cookie = "cm_demo_category=engineering; path=/";
    render(<JobsPage />);
    await flushAll();
    expect(notice()).toContain("You asked for the setup page. Your setup is already finished, so we opened your jobs.");
    expect(notice()).toContain("The list shows the category Engineering");
    cleanup();
    render(<JobsPage />);
    await flushAll();
    expect(notice()).toBeNull();
  });

  it("names no category when none is applied, and says nothing on an ordinary visit", async () => {
    render(<JobsPage />);
    await flushAll();
    expect(notice()).toBeNull();
    cleanup();
    document.cookie = "cm_onb_replaced=1; path=/";
    render(<JobsPage />);
    await flushAll();
    expect(notice()).not.toContain("category");
  });
});
