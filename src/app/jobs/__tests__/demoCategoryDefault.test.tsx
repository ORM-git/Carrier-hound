// @vitest-environment jsdom
// Owner, 19 Dec 2026: "signed in baad choose kara do, default me computer science rakhdo". The reader who reaches the
// category step must see their category already chosen, not a blank list beside a sentence saying the demo opens on it.
// The catalog has no Computer Science entry and the category set is frozen, so the default is the catalog's
// software/engineering function - and it has to be the same value the continue button records, or a reader who looks and
// a reader who just continues would end up in different places.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { flush, h, installBrowserStandIns, resetHarness } from "./jobsHarness";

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

const clearCookies = () => {
  for (const name of ["cm_demo_window", "cm_demo_category"]) document.cookie = `${name}=; path=/; max-age=0`;
};

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  localStorage.clear();
  clearCookies();
  // The step the gate sends an unpaid reader to, with no category chosen yet.
  window.history.replaceState(null, "", "/demo?phase=category&next=%2Fjobs");
  h.user = { id: "fx-free", email: "free@example.invalid" };
  h.isPro = false;
});
afterEach(() => {
  cleanup();
  clearCookies();
});

describe("the category step opens on the default", () => {
  it("shows the default already chosen, without the reader touching the picker", async () => {
    render(<JobsPage />);
    await flush();

    await waitFor(() => expect(screen.getByTestId("demo-category-step")).toBeTruthy());
    // The picker renders the chosen value as its selected chip; a blank step has no such chip.
    await waitFor(() => {
      const step = screen.getByTestId("demo-category-step");
      expect(step.textContent).toContain("Engineering & Software");
    });
    // The picker renders the chosen value as its own chip, and the chip's clear control names it.
    const chip = screen.getByLabelText("Clear job function Engineering & Software");
    expect(chip).toBeTruthy();
    expect(screen.getByTestId("demo-category-step").contains(chip)).toBe(true);
  });

  // The half that keeps it honest: looking is not choosing. An arrival that is abandoned leaves no durable record, so
  // the gate's cookie is written by the pick and the continue button, not by rendering the step.
  it("writes no category cookie just by rendering the step", async () => {
    render(<JobsPage />);
    await flush();

    await waitFor(() => expect(screen.getByTestId("demo-category-step")).toBeTruthy());
    expect(document.cookie).not.toContain("cm_demo_category");
  });
});
