// @vitest-environment jsdom
// Owner, 19 Dec 2026: "signed in baad choose kara do, default me computer science rakhdo". The reader who reaches the
// category step must see their category already chosen, not a blank list beside a sentence saying the demo opens on it.
// The catalog has no Computer Science entry and the category set is frozen, so the default is the catalog's
// software/engineering function - and it has to be the same value the continue button records, or a reader who looks and
// a reader who just continues would end up in different places.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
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

const realFetch = globalThis.fetch;

const clearCookies = () => {
  // The owner stamp is a cookie of its own and its name starts with the category cookie's name, so a jar cleared by
  // substring would leave the stamp behind and the next cell would read it. Named in full for that reason.
  for (const name of ["cm_demo_window", "cm_demo_category", "cm_demo_category_owner"])
    document.cookie = `${name}=; path=/; max-age=0`;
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

  // The action the visual state invites, and the one that was broken: a reader who sees the chip already chosen clicks
  // it to confirm. JobFunctionPicker reports a click on the active option as "", and the step used to ignore that and
  // do nothing - no session, no tour, no advance. On this step a clear means "keep the default and continue".
  it("advances when the reader clicks the chip that is already chosen", async () => {
    // No next= here: this is the step's own continuation, which is the tour. With a destination the same click leaves
    // for /jobs, and that navigation is asserted on the live walk rather than in jsdom.
    window.history.replaceState(null, "", "/demo?phase=category");
    const calls: Array<{ url: string; body: string }> = [];
    globalThis.fetch = vi.fn(async (input: any, init: any = {}) => {
      const url = String(input);
      calls.push({ url, body: typeof init?.body === "string" ? init.body : "" });
      if (url.includes("/api/jobs/demo/session")) {
        return new Response(JSON.stringify({ token: "tok-demo", ids: ["d-1"] }), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (url.includes("/api/jobs/demo?")) {
        return new Response(JSON.stringify({ jobs: [] }), { status: 200, headers: { "content-type": "application/json" } });
      }
      return new Response(JSON.stringify({}), { status: 200, headers: { "content-type": "application/json" } });
    }) as any;

    render(<JobsPage />);
    await flush();
    await waitFor(() => expect(screen.getByTestId("demo-category-step")).toBeTruthy());

    // The chip's own control, which is what the picker calls when the chosen value is clicked again.
    fireEvent.click(screen.getByLabelText("Clear job function Engineering & Software"));

    // The step advances, and the session that follows carries the default - not an empty category.
    await waitFor(() => expect(screen.queryByTestId("demo-category-step")).toBeNull());
    await waitFor(() => expect(calls.some((c) => c.url.includes("/api/jobs/demo/session"))).toBe(true));
    const session = calls.find((c) => c.url.includes("/api/jobs/demo/session"))!;
    expect(session.body).toContain("engineering");
    expect(document.cookie).toContain("cm_demo_category=engineering");
    globalThis.fetch = realFetch;
  });

  // The half that keeps it honest: looking is not choosing. An arrival that is abandoned leaves no durable record, so
  // the gate's cookie is written by the pick and the continue button, not by rendering the step.
  it("writes no category cookie just by rendering the step", async () => {
    render(<JobsPage />);
    await flush();

    await waitFor(() => expect(screen.getByTestId("demo-category-step")).toBeTruthy());
    // Asserted on the exact cookie, `name=`, not on the bare name: the owner stamp (`cm_demo_category_owner`) has the
    // category cookie's name as its prefix, so a substring assertion cannot tell the two apart and would fail on a
    // cookie this cell was never written about.
    expect(document.cookie).not.toContain("cm_demo_category=");
  });
});
