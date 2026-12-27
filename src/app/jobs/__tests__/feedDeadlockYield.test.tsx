// @vitest-environment jsdom
// Owner, 13 Dec: "scroll niche jaa hi nhi rha he". Measured signed-in on the live build: 36 cards rendered, 8,839px of
// page, six End presses in 14 seconds, ZERO requests, five pages already fetched. `reached` counts RENDERED cards while
// `loaded` counts fetched pages, so on a degraded answer - where most fetched rows never survive the filter - the loader
// runs three pages ahead of what rendered, refillTarget returns null, reachPage returns early, and BOTH automatic paths
// (card observer and tail sentinel) are dead. These pin the yield-bounded escape from that state.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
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

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  localStorage.clear();
  window.history.replaceState(null, "", "/jobs");
  h.user = { id: "fx-pro", email: "pro@example.invalid" };
  h.isPro = true;
});
afterEach(() => cleanup());

const ids = (n: number, from = 1) => Array.from({ length: n }, (_, k) => fixtureJob(from + k));
// A gesture that does NOT mark cards as seen: the wheel path arms the sentinel, which is what a reader does when the
// list has stopped and they keep pushing.
const gesture = () => window.dispatchEvent(new WheelEvent("wheel", { deltaY: 120 }));

describe("a filter that has run dry still ends the list", () => {
  it("a filter that has genuinely run dry still ends instead of fetching forever", async () => {
    const asked: number[] = [];
    h.transport = async (opts: any) => {
      const p = Number(opts?.page ?? 1);
      asked.push(p);
      // Every page repeats the same 25 rows: nothing new ever arrives, and the server keeps saying there is more.
      return page(ids(25), true, 500);
    };
    render(<JobsPage />);
    await flush();
    for (let i = 0; i < 6; i++) {
      gesture();
      await flush();
    }
    const settled = asked.length;
    await flush();
    expect(asked.length).toBe(settled);
    // Two consecutive cardless pages end the run, so the ceiling is never what stops it.
    expect(settled).toBeLessThan(12);
    // Revert-first: without the cardless rule the loader keeps taking one page per gesture up to the ceiling.
  }, 20000);
});
