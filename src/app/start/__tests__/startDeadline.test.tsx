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
const billing = vi.hoisted(() => ({ isPro: false, hang: false, planCalls: 0 }));

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: nav.replace, push: nav.push }) }));
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: {
      getSession: async () => ({
        data: { session: account.token ? { access_token: account.token } : null },
      }),
    },
  }),
}));
const mockPhCapture = vi.hoisted(() => vi.fn());
vi.mock("@/lib/analytics/posthog", () => ({ phCapture: (...a: any[]) => mockPhCapture(...a) }));

vi.mock("@/lib/billing/subscription", () => ({
  AUTH_READ_TIMEOUT_MS: 5000,
  getProAccessStatus: async () => {
    billing.planCalls++;
    return billing.hang ? new Promise(() => {}) : { isPro: billing.isPro };
  },
}));
// A hard navigation, mocked: the deadline's screen must leave by replacing the document, and jsdom's location is not
// writable. What matters is that it is not a router call, which the assertions below hold.
const hard = vi.hoisted(() => ({ hardNavigate: vi.fn() }));
vi.mock("@/lib/navigation/hardNavigate", () => hard);

import StartPage from "@/app/start/page";

void React;

// Mirrors START_DEADLINE_MS in the page. Fifteen seconds, from the measured 3-10s band on a clean load.
const DEADLINE = 15000;
// Mirrors PLAN_READ_TIMEOUT_MS in the page: AUTH_READ_TIMEOUT_MS (5s) + 1s.
const PLAN_BOUND = 6000;

beforeEach(() => {
  vi.useFakeTimers();
  nav.replace.mockClear();
  mockPhCapture.mockClear();
  nav.push.mockClear();
  hard.hardNavigate.mockClear();
  billing.isPro = false;
  billing.hang = false;
  billing.planCalls = 0;
  account.token = "token";
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.history.replaceState({}, "", "/start?next=%2Fjobs");
  globalThis.fetch = (async () => ({
    ok: true,
    status: 200,
    json: async () => ({ onboardingCompleted: false }),
  })) as unknown as typeof fetch;
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("the /start deadline", () => {
  it("renders a screen the reader can act on when the check never settles", async () => {
    // The account-status read never answers, so nothing downstream of it can start: this is the only way to reach the
    // deadline now that the plan read has its own bound.
    globalThis.fetch = (() => new Promise(() => {})) as unknown as typeof fetch;
    await act(async () => {
      render(<StartPage />);
    });
    // Still checking, because nothing has settled: this is the state he was stuck in.
    expect(nav.replace).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(DEADLINE + 100);
    });
    // The assertion that matters: a screen with a control on it, not a spinner. The old code called router.replace
    // here, which is a soft navigation - it does not fail and does not time out, it simply never commits, which is
    // exactly how he ended up on a spinner with no exit.
    expect(screen.getByTestId("start-continue")).toBeTruthy();
    expect(screen.getByTestId("start-signin")).toBeTruthy();
    expect(nav.replace).not.toHaveBeenCalled();
  });

  it("does not let a late answer redirect a reader who has already been sent on", async () => {
    let release: (v: unknown) => void = () => {};
    billing.isPro = true;
    globalThis.fetch = (async () => ({
      ok: true,
      status: 200,
      json: () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    })) as unknown as typeof fetch;
    await act(async () => {
      render(<StartPage />);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(DEADLINE + 100);
    });
    expect(screen.getByTestId("start-continue")).toBeTruthy();
    // The hung read now answers. It must not take the screen back or navigate on the reader's behalf.
    await act(async () => {
      release({ onboardingCompleted: true });
      await vi.advanceTimersByTimeAsync(100);
    });
    expect(screen.getByTestId("start-continue")).toBeTruthy();
    expect(nav.replace).not.toHaveBeenCalled();
  });

  it("still routes an answered check exactly as before", async () => {
    await act(async () => {
      render(<StartPage />);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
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
    expect(mockPhCapture.mock.calls.filter((c) => c[0] === "start_deadline_exceeded")).toHaveLength(
      0
    );
  });

  it("does not fire the deadline on a check that answers quickly", async () => {
    billing.isPro = false;
    window.history.replaceState({}, "", "/start?next=%2Fsettings");
    await act(async () => {
      render(<StartPage />);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(screen.getByTestId("start-signup")).toBeTruthy();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(DEADLINE + 1000);
    });
    // The chooser is up and the deadline did not move the reader off it.
    expect(nav.replace).not.toHaveBeenCalled();
  });
});

describe("the deadline cannot become a loop", () => {
  it("sends the reader to the login door on a second pass, not back to the destination", async () => {
    // A stale session that /jobs rejects and /login accepts would otherwise cycle through this page every deadline.
    globalThis.fetch = (() => new Promise(() => {})) as unknown as typeof fetch;
    const first = render(<StartPage />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(DEADLINE + 100);
    });
    expect(screen.getByTestId("start-continue")).toBeTruthy();
    first.unmount();
    nav.replace.mockClear();
    mockPhCapture.mockClear();
    render(<StartPage />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(DEADLINE + 100);
    });
    // The second pass offers the login door and nothing else - not the destination that just bounced them.
    expect(screen.queryByTestId("start-continue")).toBeNull();
    expect(screen.getByTestId("start-signin")).toBeTruthy();
    expect(nav.replace).not.toHaveBeenCalled();
  });
});

describe("the deadline with storage that refuses to answer", () => {
  it("still routes the reader when sessionStorage throws", async () => {
    // The branch most likely to be inverted by a future edit: "we cannot prove it is not a loop, so do not route".
    // That would trap the exact reader the deadline exists to release, and it would do it on a green suite unless
    // this case exists. Verified by mutating the catch to `return` - it must redden here.
    // A hang before the plan read: the plan read's own bound would otherwise decide at 6s and this case would never
    // reach the deadline's storage branch.
    globalThis.fetch = (() => new Promise(() => {})) as unknown as typeof fetch;
    // Replace the storage object itself: jsdom hands out a fresh Storage per access, so spying on one instance does
    // not reach the code under test - the first version of this test passed for exactly that reason.
    const blocked = {
      getItem: vi.fn(() => {
        throw new Error("storage blocked");
      }),
      setItem: vi.fn(() => {
        throw new Error("storage blocked");
      }),
      removeItem: vi.fn(() => {
        throw new Error("storage blocked");
      }),
      clear: vi.fn(),
      key: vi.fn(() => null),
      length: 0,
    } as unknown as Storage;
    const original = Object.getOwnPropertyDescriptor(window, "sessionStorage");
    Object.defineProperty(window, "sessionStorage", { configurable: true, get: () => blocked });
    await act(async () => {
      render(<StartPage />);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(DEADLINE + 100);
    });
    // The stub must have been reached, or this test proves nothing about the catch.
    expect(blocked.getItem).toHaveBeenCalled();
    expect(screen.getByTestId("start-continue")).toBeTruthy();
    if (original) Object.defineProperty(window, "sessionStorage", original);
  });
});

describe("the plan read's own bound", () => {
  it("decides the route at the plan bound instead of waiting for the deadline", async () => {
    // His case exactly: status answered, the subscriptions read never did. The page must decide at 6s, not at 15s.
    billing.isPro = true;
    billing.hang = true;
    await act(async () => {
      render(<StartPage />);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PLAN_BOUND - 500);
    });
    expect(nav.replace).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    // A Jobs destination: the feed's own gate decides, which is the same gate a reader who never passed through this
    // page meets. The page does not invent "not paid" from a read that did not answer.
    // And it leaves by replacing the document: a soft navigation here would not commit on the network that stalled the
    // read, which would put the reader back on the deadline at 15s - the wall clock this fix exists to cut.
    expect(hard.hardNavigate).toHaveBeenCalledWith("/jobs");
    expect(nav.replace).not.toHaveBeenCalled();
    expect(mockPhCapture).toHaveBeenCalledWith("start_plan_read_timeout", {});
    // And the deadline never fired.
    expect(mockPhCapture.mock.calls.filter((c) => c[0] === "start_deadline_exceeded")).toHaveLength(
      0
    );
  });

  it("shows the chooser when a plan read for a non-Jobs destination does not answer", async () => {
    billing.isPro = true;
    billing.hang = true;
    window.history.replaceState({}, "", "/start?next=%2Fsettings");
    await act(async () => {
      render(<StartPage />);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PLAN_BOUND + 500);
    });
    expect(screen.getByTestId("start-signup")).toBeTruthy();
    expect(nav.replace).not.toHaveBeenCalled();
  });
});

describe("the way out of the deadline's screen", () => {
  it("replaces the document at the destination rather than routing to it", async () => {
    globalThis.fetch = (() => new Promise(() => {})) as unknown as typeof fetch;
    await act(async () => {
      render(<StartPage />);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(DEADLINE + 100);
    });
    await act(async () => {
      screen.getByTestId("start-continue").click();
    });
    expect(hard.hardNavigate).toHaveBeenCalledWith("/jobs");
    expect(nav.replace).not.toHaveBeenCalled();
    expect(mockPhCapture).toHaveBeenCalledWith("start_fallback_action", {
      action: "continue",
      stage: "account-status",
    });
  });

  it("offers the login door, carrying the destination, as a hard navigation", async () => {
    globalThis.fetch = (() => new Promise(() => {})) as unknown as typeof fetch;
    await act(async () => {
      render(<StartPage />);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(DEADLINE + 100);
    });
    await act(async () => {
      screen.getByTestId("start-signin").click();
    });
    expect(hard.hardNavigate).toHaveBeenCalledWith("/login?returnTo=%2Fjobs");
    expect(mockPhCapture).toHaveBeenCalledWith("start_fallback_action", {
      action: "signin",
      stage: "account-status",
    });
  });

  /**
   * Row 514, 2 Jan 2027: the page awaited the account-status fetch and its JSON, and only then called
   * getProAccessStatus, so an unfinished reader waited for the sum of the two. The status read is held open here and
   * the test asks whether the plan read has been asked for yet. On the old page it had not.
   */
  it("asks for the plan while the account read is still open", async () => {
    let releaseStatus: (value: any) => void = () => {};
    globalThis.fetch = (() =>
      new Promise((resolve) => {
        releaseStatus = resolve;
      })) as unknown as typeof fetch;

    await act(async () => {
      render(<StartPage />);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(billing.planCalls).toBe(1);

    await act(async () => {
      releaseStatus({ ok: true, status: 200, json: async () => ({ onboardingCompleted: true }) });
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(nav.replace).toHaveBeenCalledWith("/jobs");
  });
});
