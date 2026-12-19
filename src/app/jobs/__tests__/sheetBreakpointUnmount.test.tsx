// @vitest-environment jsdom
// Queue note, 18 Dec: "phone-sheet breakpoint unmount". A phone sheet left open when the viewport crosses to desktop
// must close, not swap to another instance - the overlay keeps the reader's next tap either way. This is the direction
// jobsPhoneHidden.test.tsx does not cover: that one starts on the desktop drawer and crosses to phone.
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { fixtureJob, flush, installBrowserStandIns, page, resetHarness, h } from "./jobsHarness";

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

let phone = true;
let listeners: Array<() => void> = [];

beforeEach(() => {
  resetHarness();
  installBrowserStandIns();
  phone = true;
  listeners = [];
  window.localStorage.clear();
  window.history.replaceState(null, "", "/jobs");
  window.matchMedia = ((q: string) => ({
    get matches() {
      const m = /max-width:\s*(\d+)/.exec(q);
      return m ? phone : false;
    },
    media: q,
    onchange: null,
    addEventListener: (_e: string, f: () => void) => listeners.push(f),
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  })) as any;
  h.desktop = false;
  h.isPro = false;
  h.user = { id: "sheet-user", email: "fixture@example.invalid" };
  h.transport = async () => page([fixtureJob(1)], false, 1);
});

afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/jobs");
});

const openDialogs = () => screen.queryAllByRole("dialog");

describe("a sheet open at phone width closes when the viewport crosses to desktop", () => {
  it("does not leave a sheet open after the breakpoint change", async () => {
    render(<JobsPage />);
    await flush();
    await flush();

    fireEvent.click(screen.getByRole("button", { name: /open filter settings/i }));
    await flush();
    const openOnPhone = openDialogs().length;
    expect(openOnPhone).toBeGreaterThan(0);

    await act(async () => {
      phone = false;
      listeners.forEach((f) => f());
    });
    await flush();
    await flush();

    expect(openDialogs().length).toBe(0);
  });
});
