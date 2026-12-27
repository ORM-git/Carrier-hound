// @vitest-environment jsdom
// A continuation page that fails ends as the Retry state in place of Load More, which reads as the end
// of the list. Nothing recorded it, so a broken continuation was invisible in the dashboards (row 32).
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { fixtureJob, flush, h, installBrowserStandIns, io, page, range, resetHarness } from "./jobsHarness";

vi.mock("@/lib/jobs/service", async () => (await import("./jobsHarness")).jobsServiceMock());
vi.mock("@/lib/auth/session", async () => (await import("./jobsHarness")).sessionMock());
vi.mock("@/lib/billing/subscription", async () => (await import("./jobsHarness")).billingMock());
vi.mock("@/lib/tracker/storage", async () => (await import("./jobsHarness")).trackerMock());
vi.mock("@/lib/resume/storage", async () => (await import("./jobsHarness")).resumeStorageMock());
vi.mock("next/navigation", async () => (await import("./jobsHarness")).navigationMock());
vi.mock("@/lib/analytics/funnel", async () => (await import("./jobsHarness")).funnelMock());
vi.mock("@/lib/supabase/client", async () => (await import("./jobsHarness")).supabaseClientMock());
vi.mock("react-toastify", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn() }) }));
vi.mock("@/components/monitoring/GlobalErrorReporter", () => ({ reportClientError: vi.fn() }));

import JobsPage from "@/app/jobs/page";
import { reportClientError } from "@/components/monitoring/GlobalErrorReporter";

const USER = { id: "fx-user", email: "fixture@example.invalid" };
const jobs = (ids: number[]) => ids.map((i) => fixtureJob(i));

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  localStorage.clear();
  vi.mocked(reportClientError).mockClear();
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/jobs");
});

/** Delivers an IntersectionObserver entry only for the matching observed elements, as a real scroll does. */
function fire(match: (el: HTMLElement) => boolean) {
  for (const inst of io.instances) {
    if (inst.disconnected) continue;
    const els = inst.els.filter((el) => match(el as HTMLElement));
    if (els.length) {
      inst.cb(
        els.map((target) => ({ isIntersecting: true, target }) as unknown as IntersectionObserverEntry),
        {} as IntersectionObserver
      );
    }
  }
}

/** Only the tail sentinel enters view, after a downward wheel, as a reader reaching the end does. */
async function tail() {
  await act(async () => {
    window.dispatchEvent(new WheelEvent("wheel", { deltaY: 100 }));
    fire((el) => el.dataset.testid === "jobs-load-more-sentinel");
  });
  await flush();
}

describe("a failed continuation", () => {
  it("is recorded instead of failing silently", async () => {
    h.user = USER;
    h.prefs = null;
    let call = 0;
    h.transport = async () => {
      call += 1;
      if (call === 1) return page(jobs(range(1, 25)), true);
      throw new Error("continuation exploded");
    };
    render(<JobsPage />);
    await act(async () => { await flush(); });
    await tail();
    await waitFor(() => expect(vi.mocked(reportClientError)).toHaveBeenCalled(), { timeout: 8000 }).catch(() => {});
    const reported = vi.mocked(reportClientError).mock.calls.map((c) => String((c[0] as Error)?.message ?? c[0]));
    expect(reported.join(" | ")).toContain("continuation exploded");
  });
});
