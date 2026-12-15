// @vitest-environment jsdom
// Owner, 15 Dec, via main: after a page that brought nothing, the auto-chain must stop on its own and the reader must
// have to press deliberately. No new copy - the surface already says "Couldn't load more jobs." with Retry.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { fixtureJob, flush, installBrowserStandIns, io, page, range, resetHarness, h } from "./jobsHarness";

vi.mock("@/lib/jobs/service", async () => (await import("./jobsHarness")).jobsServiceMock());
vi.mock("@/lib/auth/session", async () => (await import("./jobsHarness")).sessionMock());
vi.mock("@/lib/billing/subscription", async () => (await import("./jobsHarness")).billingMock());
vi.mock("@/lib/tracker/storage", async () => (await import("./jobsHarness")).trackerMock());
vi.mock("@/lib/resume/storage", async () => (await import("./jobsHarness")).resumeStorageMock());
vi.mock("next/navigation", async () => (await import("./jobsHarness")).navigationMock());

import JobsPage from "@/app/jobs/page";

const jobs = (ids: number[]) => ids.map((i) => fixtureJob(i));
const idle = () => waitFor(() => expect(screen.queryByText("Loading Positions...")).toBeNull(), { timeout: 10000 });

vi.setConfig({ testTimeout: 60000 });
beforeAll(() => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co",
    NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon-fake",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    NEXT_PUBLIC_BILLING_ENABLED: "true",
    __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
  });
  installBrowserStandIns();
});
beforeEach(() => { resetHarness(); localStorage.clear(); sessionStorage.clear(); });
afterEach(() => { cleanup(); window.history.replaceState(null, "", "/jobs"); });

describe("a page that brought nothing stops the automatic chain", () => {
  it("stops asking on its own and leaves the reader a control to press", async () => {
    h.desktop = true;
    h.transport = async ({ cursor }: any) => {
      if (!cursor) return { ...page(jobs(range(1, 25)), true), nextCursor: "c1" };
      // The route's failed-tail answer: nothing to add, still not the end, and it says why.
      return { jobs: [], totalCount: null, nextCursor: null, hasNextPage: true, isDegraded: true, degradedReason: "tail-unavailable" } as any;
    };
    window.history.replaceState(null, "", "/jobs");
    render(<JobsPage />);
    await flush();
    await idle();

    await act(async () => { window.dispatchEvent(new WheelEvent("wheel", { deltaY: 100 })); });
    await flush(30);
    await idle();
    const afterFirst = h.calls.length;

    // More gestures and observer fires must not turn into more requests on their own.
    for (let i = 0; i < 3; i++) {
      await act(async () => {
        window.dispatchEvent(new WheelEvent("wheel", { deltaY: 200 }));
        for (const inst of io.instances) {
          if (inst.disconnected) continue;
          const els = inst.els.filter((el) => (el as HTMLElement).dataset.testid === "jobs-load-more-sentinel");
          if (els.length) inst.cb(els.map((target) => ({ isIntersecting: true, target }) as unknown as IntersectionObserverEntry), {} as IntersectionObserver);
        }
      });
      await flush(20);
    }
    expect(h.calls.length).toBe(afterFirst);
    // And there is something to press.
    expect(screen.queryByRole("button", { name: /Load More Verified Positions|Retry/ })).not.toBeNull();
  });
});
