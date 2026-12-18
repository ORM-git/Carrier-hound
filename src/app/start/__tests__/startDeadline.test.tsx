// @vitest-environment jsdom
/**
 * 18 Dec 2026: a paying reader's sign-in landed on /start?next=%2Fjobs and stayed on "Checking where you left off".
 * The page awaited two network calls with no timeout, and a promise that never settles never rejects - so the catch
 * that exists could not help, and nothing else could either.
 *
 * These cases assert the reader REACHES the destination, not that a timer fired. The second assertion would pass on
 * the broken code, because a timer firing is exactly what a page with no deadline never does.
 */
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";

const nav = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn() }));
const account = vi.hoisted(() => ({ token: "token" as string | null }));
const billing = vi.hoisted(() => ({ isPro: false, hang: false }));

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: nav.replace, push: nav.push }) }));
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: {
      getSession: async () => ({ data: { session: account.token ? { access_token: account.token } : null } }),
    },
  }),
}));
const mockPhCapture = vi.hoisted(() => vi.fn());
vi.mock("@/lib/analytics/posthog", () => ({ phCapture: (...a: any[]) => mockPhCapture(...a) }));

vi.mock("@/lib/billing/subscription", () => ({
  getProAccessStatus: async () => (billing.hang ? new Promise(() => {}) : { isPro: billing.isPro }),
}));

import StartPage from "@/app/start/page";

void React;

// Mirrors START_DEADLINE_MS in the page. Fifteen seconds, from the measured 3-10s band on a clean load.
const DEADLINE = 15000;

beforeEach(() => {
  vi.useFakeTimers();
  nav.replace.mockClear();
  mockPhCapture.mockClear();
  nav.push.mockClear();
  billing.isPro = false;
  billing.hang = false;
  account.token = "token";
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.history.replaceState({}, "", "/start?next=%2Fjobs");
  globalThis.fetch = (async () => ({ ok: true, status: 200, json: async () => ({ onboardingCompleted: false }) })) as unknown as typeof fetch;
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("the /start deadline", () => {
  it("lets the reader through when the check never settles", async () => {
    // A Pro, not-onboarded account: the third await, the one his account takes.
    billing.isPro = true;
    billing.hang = true;
    await act(async () => { render(<StartPage />); });
    // Still checking, because nothing has settled: this is the state he was stuck in.
    expect(nav.replace).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(DEADLINE + 100); });
    // The assertion that matters: the reader is somewhere, not still on "one moment".
    expect(nav.replace).toHaveBeenCalledWith("/jobs");
  });

  it("does not let a late answer redirect a reader who has already been sent on", async () => {
    let release: (v: unknown) => void = () => {};
    billing.isPro = true;
    globalThis.fetch = (async () => ({
      ok: true,
      status: 200,
      json: () => new Promise((resolve) => { release = resolve; }),
    })) as unknown as typeof fetch;
    await act(async () => { render(<StartPage />); });
    await act(async () => { await vi.advanceTimersByTimeAsync(DEADLINE + 100); });
    expect(nav.replace).toHaveBeenCalledWith("/jobs");
    const callsAfterDeadline = nav.replace.mock.calls.length;
    // The hung read now answers. It must not send the reader anywhere a second time.
    await act(async () => {
      release({ onboardingCompleted: true });
      await vi.advanceTimersByTimeAsync(100);
    });
    expect(nav.replace.mock.calls.map((c) => c[0])).toEqual(Array(callsAfterDeadline).fill("/jobs"));
  });

  it("still routes an answered check exactly as before", async () => {
    await act(async () => { render(<StartPage />); });
    await act(async () => { await vi.advanceTimersByTimeAsync(50); });
    // This is a Jobs destination with onboarding complete.
    expect(nav.replace.mock.calls.every((c) => c[0] === "/jobs")).toBe(true);
  });

  it("records the stage the deadline interrupted, and nothing else about the reader", async () => {
    // "The page hung" is not actionable; "the account-status read hung" is. The console line that used to be the only
    // record is collected by nothing, so this is the signal that makes the hang measurable at all.
    account.token = "token";
    globalThis.fetch = (() => new Promise(() => {})) as unknown as typeof fetch; // /api/account/status never answers
    render(<StartPage />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(DEADLINE);
    });

    expect(mockPhCapture).toHaveBeenCalledTimes(1);
    const [name, props] = mockPhCapture.mock.calls[0];
    expect(name).toBe("start_deadline_exceeded");
    expect(props.stage).toBe("account-status");
    // Stage only: no destination, no ids, no duration. A destination can carry a job id.
    expect(Object.keys(props)).toEqual(["stage"]);
  });

  it("records nothing when the check answers in time", async () => {
    render(<StartPage />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(mockPhCapture.mock.calls.filter((c) => c[0] === "start_deadline_exceeded")).toHaveLength(0);
  });

  it("does not fire the deadline on a check that answers quickly", async () => {
    billing.isPro = false;
    window.history.replaceState({}, "", "/start?next=%2Fsettings");
    await act(async () => { render(<StartPage />); });
    await act(async () => { await vi.advanceTimersByTimeAsync(50); });
    expect(screen.getByTestId("start-signup")).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(DEADLINE + 1000); });
    // The chooser is up and the deadline did not move the reader off it.
    expect(nav.replace).not.toHaveBeenCalled();
  });
});

describe("the deadline cannot become a loop", () => {
  it("sends the reader to the login door on a second pass, not back to the destination", async () => {
    // A stale session that /jobs rejects and /login accepts would otherwise cycle through this page every deadline.
    billing.isPro = true;
    billing.hang = true;
    const first = render(<StartPage />);
    await act(async () => { await vi.advanceTimersByTimeAsync(DEADLINE + 100); });
    expect(nav.replace).toHaveBeenLastCalledWith("/jobs");
    first.unmount();
    nav.replace.mockClear();
  mockPhCapture.mockClear();
    render(<StartPage />);
    await act(async () => { await vi.advanceTimersByTimeAsync(DEADLINE + 100); });
    expect(nav.replace).toHaveBeenLastCalledWith("/login?returnTo=%2Fjobs");
  });
});

describe("the deadline with storage that refuses to answer", () => {
  it("still routes the reader when sessionStorage throws", async () => {
    // The branch most likely to be inverted by a future edit: "we cannot prove it is not a loop, so do not route".
    // That would trap the exact reader the deadline exists to release, and it would do it on a green suite unless
    // this case exists. Verified by mutating the catch to `return` - it must redden here.
    billing.isPro = true;
    billing.hang = true;
    // Replace the storage object itself: jsdom hands out a fresh Storage per access, so spying on one instance does
    // not reach the code under test - the first version of this test passed for exactly that reason.
    const blocked = {
      getItem: vi.fn(() => { throw new Error("storage blocked"); }),
      setItem: vi.fn(() => { throw new Error("storage blocked"); }),
      removeItem: vi.fn(() => { throw new Error("storage blocked"); }),
      clear: vi.fn(),
      key: vi.fn(() => null),
      length: 0,
    } as unknown as Storage;
    const original = Object.getOwnPropertyDescriptor(window, "sessionStorage");
    Object.defineProperty(window, "sessionStorage", { configurable: true, get: () => blocked });
    await act(async () => { render(<StartPage />); });
    await act(async () => { await vi.advanceTimersByTimeAsync(DEADLINE + 100); });
    // The stub must have been reached, or this test proves nothing about the catch.
    expect(blocked.getItem).toHaveBeenCalled();
    expect(nav.replace).toHaveBeenCalledWith("/jobs");
    if (original) Object.defineProperty(window, "sessionStorage", original);
  });
});
