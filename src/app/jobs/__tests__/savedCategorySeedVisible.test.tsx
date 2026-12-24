// @vitest-environment jsdom
// Owner, 19 Dec 2026: he chose Sales in onboarding and the feed of a signed-in Free account showed Engineering. The
// saved categories were written; the control that applies them was never seeded from them. These pin the two halves
// together - what the control says and what the request carries are the same function - and pin the guard that lets a
// reader who already clicked a category keep it.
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
  h.isPro = false;
  localStorage.clear();
  sessionStorage.clear();
  h.user = { id: "saved-category-user", email: "fixture@example.invalid" };
  h.transport = async () => page([fixtureJob(1)], false, 1);
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/jobs");
});

describe("a saved job function reaches the feed that ranks on it", () => {
  it("sends the saved function when the request names none, and shows it in the control", async () => {
    h.prefs = { categories: ["sales"], countryCode: "IN" } as any;
    const seen: any[] = [];
    h.transport = async (opts: any) => { seen.push(opts); return page([fixtureJob(1)], false, 1); };

    await mount("/jobs");

    expect(String(seen[seen.length - 1]?.category)).toBe("sales");
    expect(screen.getByLabelText(/Job category filter:/).getAttribute("aria-label")).toMatch(/Sales/);
  });

  it("keeps the category the reader's own URL names", async () => {
    h.prefs = { categories: ["sales"], countryCode: "IN" } as any;
    const seen: any[] = [];
    h.transport = async (opts: any) => { seen.push(opts); return page([fixtureJob(1)], false, 1); };

    await mount("/jobs?category=marketing");

    expect(String(seen[seen.length - 1]?.category)).toBe("marketing");
    expect(screen.getByLabelText(/Job category filter:/).getAttribute("aria-label")).toMatch(/Marketing/);
  });

  it("sends no category when the row carries none", async () => {
    h.prefs = { countryCode: "IN" } as any;
    const seen: any[] = [];
    h.transport = async (opts: any) => { seen.push(opts); return page([fixtureJob(1)], false, 1); };

    await mount("/jobs");

    expect(String(seen[seen.length - 1]?.category || "")).toBe("");
  });
});
