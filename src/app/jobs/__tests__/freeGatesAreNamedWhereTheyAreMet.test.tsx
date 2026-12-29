// @vitest-environment jsdom
// Live walk, 23 Dec 2026, Free: Tracker sits in the sidebar as an ordinary nav item and the tap lands on
// /pricing?next=%2Ftracker, while the Applied tab's empty state says "Mark jobs as applied to track interview stages,
// application dates, and notes in one place." A Free reader is told there is one place to keep their applications and
// is not told that place is the paywall. Both surfaces now name the plan where the reader meets them.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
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

async function mount(url: string) {
  window.history.replaceState(null, "", url);
  const view = render(<JobsPage />);
  await act(async () => { await flush(); });
  return view;
}

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  h.desktop = true;
  localStorage.clear();
  sessionStorage.clear();
  h.user = { id: "u1", email: "u1@example.com" };
  h.apps = [];
  h.transport = async () => page([], false, 0);
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/jobs");
});

describe("a gate is named where the reader meets it", () => {
  it("Free: the Applied empty state names the plan instead of pointing at the paywall", async () => {
    h.isPro = false;
    await mount("/jobs?tab=applied");
    expect(screen.getByText("No tracked applications yet")).toBeTruthy();
    expect(screen.getByText("Tracking applications is part of Pro.")).toBeTruthy();
    // The sentence that pointed at the tracker as though it were open.
    expect(screen.queryByText(/Mark jobs as applied to track interview stages/)).toBeNull();
  });

  it("Free: the sidebar's Tracker item reads as gated before it is clicked", async () => {
    h.isPro = false;
    await mount("/jobs");
    const tracker = screen.getByLabelText("Tracker: Pro feature");
    expect(tracker.getAttribute("data-locked")).toBe("true");
    // Still the same destination: the gate is unchanged, only its label is.
    expect(tracker.getAttribute("href")).toBe("/tracker");
    expect(screen.queryByLabelText("Tracker")).toBeNull();
  });

  it("Pro: both stay as they were, so the copy is not blanket", async () => {
    h.isPro = true;
    await mount("/jobs?tab=applied");
    expect(screen.getByText(/Mark jobs as applied to track interview stages/)).toBeTruthy();
    expect(screen.queryByText("Tracking applications is part of Pro.")).toBeNull();
    expect(screen.getByLabelText("Tracker")).toBeTruthy();
    expect(screen.queryByLabelText("Tracker: Pro feature")).toBeNull();
  });

  // Owner, 29 Dec 2026: "Ike tracker is locked 1 want ki resume should also be locked for free users". The same pair as
  // Tracker above, because the rail gates both on the same field. What this does NOT pin is the route: /resume has no
  // paywall redirect and a Free reader who types it still gets in, which is deliberate - the upload lives there and
  // stays available to Free. The label promises the plan; the route is a separate decision the owner has not made.
  it("Free: the sidebar's Resume item reads as gated before it is clicked", async () => {
    h.isPro = false;
    await mount("/jobs");
    const resume = screen.getByLabelText("Resume: Pro feature");
    expect(resume.getAttribute("data-locked")).toBe("true");
    // The destination does not change: the gate is the label, exactly as it is for Tracker.
    expect(resume.getAttribute("href")).toBe("/resume");
    expect(screen.queryByLabelText("Resume")).toBeNull();
  });

  it("Pro: the Resume item is an ordinary destination again", async () => {
    h.isPro = true;
    await mount("/jobs");
    expect(screen.getByLabelText("Resume")).toBeTruthy();
    expect(screen.queryByLabelText("Resume: Pro feature")).toBeNull();
  });
});
