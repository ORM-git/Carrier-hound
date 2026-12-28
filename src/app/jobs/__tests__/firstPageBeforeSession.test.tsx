// @vitest-environment jsdom
// Card 2 (28 Dec 2026): the first feed fetch was gated on the session, and the session read takes the cross-tab refresh
// lock (`cm-refresh` in src/lib/supabase/client.ts). A lock that is slow therefore did not delay page one - it meant
// the bootstrap timer never started and page one was never issued at all: 4 of 61 real /jobs sessions hit
// supabase_lock_timeout and one died inside 0.9s with the lock firing after the timeout.
//
// This file hangs the auth read itself, which is the shape that lock produces, and asks the page two questions:
// does it issue page one anyway, and does the page it issues carry guest identity rather than a half-known one.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { fixtureJob, flush, h, installBrowserStandIns, page, resetHarness } from "./jobsHarness";

vi.mock("@/lib/jobs/service", async () => (await import("./jobsHarness")).jobsServiceMock());
// The auth read never resolves: the lock is held by another tab, which is the condition that killed those sessions.
const auth = vi.hoisted(() => ({ release: null as null | (() => void), hang: true, user: { id: "fx-user", email: "fixture@example.invalid" } as null | { id: string; email: string } }));
vi.mock("@/lib/auth/session", async () => {
  const harness = await import("./jobsHarness");
  const base = await harness.sessionMock();
  return {
    ...base,
    // Before the release the read hangs (the lock is held); after it, it answers with the signed-in user, which is what
    // a session landing looks like to the page.
    getAuthUser: () =>
      auth.hang
        ? new Promise((resolve) => { auth.release = () => resolve(auth.user); })
        : Promise.resolve(auth.user),
  };
});
vi.mock("@/lib/billing/subscription", async () => (await import("./jobsHarness")).billingMock());
vi.mock("@/lib/tracker/storage", async () => (await import("./jobsHarness")).trackerMock());
vi.mock("@/lib/resume/storage", async () => (await import("./jobsHarness")).resumeStorageMock());
vi.mock("next/navigation", async () => (await import("./jobsHarness")).navigationMock());
vi.mock("@/lib/analytics/funnel", async () => (await import("./jobsHarness")).funnelMock());
vi.mock("@/lib/supabase/client", async () => (await import("./jobsHarness")).supabaseClientMock());
vi.mock("react-toastify", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn() }) }));

(globalThis as any).React = React;

import JobsPage from "@/app/jobs/page";
import { FEED_BOOTSTRAP_GATE_MS } from "@/lib/jobs/feedBootstrapGate";

const USER = { id: "fx-user", email: "fixture@example.invalid" };

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  localStorage.clear();
  auth.hang = true;
  auth.release = null;
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/jobs");
});

describe("the first feed fetch does not wait for the session", () => {
  it("issues page one inside the bootstrap window while the auth read is still hanging", async () => {
    h.user = USER;
    h.transport = async () => page([fixtureJob(1)], false, 1);
    window.history.replaceState(null, "", "/jobs");

    render(<JobsPage />);
    await flush();
    // Nothing is asked before the bootstrap window: the page still gets its bounded wait.
    expect(h.calls.length).toBe(0);

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, FEED_BOOTSTRAP_GATE_MS + 200));
    });
    await flush();

    // The defect: on main the bootstrap timer never starts while the auth read hangs, so this is zero.
    expect(h.calls.length, "the feed was never asked while the auth read hung").toBeGreaterThan(0);
  }, 25000);

  it("the page it issues before the session lands is a guest page, and the reconcile replaces it", async () => {
    h.user = USER;
    h.transport = async () => page([fixtureJob(1)], false, 1);
    window.history.replaceState(null, "", "/jobs");

    render(<JobsPage />);
    await flush();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, FEED_BOOTSTRAP_GATE_MS + 200));
    });
    await flush();

    const first = h.calls[0];
    expect(first, "no first page to inspect").toBeTruthy();
    // The identity the request carries is what decides whether Pro-only fields can come back at all. Before the session
    // resolves it must be absent - a request that claims an identity it does not have is the paywall leak direction that
    // matters, and a request that waits for one is the defect this card is about.
    const carried = JSON.stringify(first);
    expect(carried, "the first page carried an identity before the session resolved").not.toContain(USER.id);
  }, 25000);
});

describe("the session landing after page one", () => {
  it("does not leave the reader on the guest page: the reconcile asks again", async () => {
    // The risk the ungated fetch introduces: if the page never reconciles when the session lands, a signed-in reader
    // keeps a guest page until they reload. This asserts the ask, not the paint.
    h.user = USER;
    h.transport = async () => page([fixtureJob(1)], false, 1);
    window.history.replaceState(null, "", "/jobs");

    render(<JobsPage />);
    await flush();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, FEED_BOOTSTRAP_GATE_MS + 200));
    });
    await flush();
    const beforeRelease = h.calls.length;
    expect(beforeRelease, "no first page to reconcile from").toBeGreaterThan(0);

    await act(async () => {
      auth.hang = false;
      auth.release?.();
      // The event a real session landing delivers, which is how the page can know without re-reading the lock.
      h.authCallback?.("SIGNED_IN", { user: auth.user, access_token: "fixture-token" });
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
    await flush();

    const afterReconcile = h.calls.length;
    expect(afterReconcile, "the session landed and the page never asked again").toBeGreaterThan(beforeRelease);

    // One reconcile, not a loop: a token refresh fires the same event again, and a second reconcile would be a third
    // fetch for a page that already has its identity.
    await act(async () => {
      h.authCallback?.("TOKEN_REFRESHED", { user: auth.user, access_token: "fixture-token-2" });
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
    await flush();
    expect(h.calls.length, "a second auth event re-issued the feed again").toBe(afterReconcile);
  }, 25000);
});
