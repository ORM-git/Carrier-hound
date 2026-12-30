// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement, act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createFakeSupabase, seedCompletedAccount } from "@/lib/auth/__tests__/fakeSupabase";
import { checkAccountOnboardingCompleted } from "@/lib/auth/onboarding";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

const mockReplace = vi.fn();
const mockUnsubscribe = vi.fn();
const mockGetSession = vi.fn();
const mockExchangeCodeForSession = vi.fn();
const mockVerifyOtp = vi.fn();
let activeSession: any = null;
const mockOnAuthStateChange = vi.fn((cb: any) => {
  const wrappedCb = (event: any, session: any) => {
    if (session) activeSession = session;
    return cb(event, session);
  };
  return {
    data: { subscription: { unsubscribe: mockUnsubscribe } },
    _listener: wrappedCb,
  };
});

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: mockReplace }),
}));

// Stateful local DB stub shared by the onboarding check (mock coverage, not real Supabase).
let fakeDb = createFakeSupabase();

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: {
      onAuthStateChange: (cb: any) => {
        const sub = mockOnAuthStateChange(cb);
        return {
          data: {
            subscription: {
              unsubscribe: mockUnsubscribe,
            },
          },
        };
      },
      getSession: async (...args: any[]) => {
        try {
          const res = await mockGetSession(...args);
          if (res?.data?.session) activeSession = res.data.session;
          if (res !== undefined) return res;
        } catch (err) {
          throw err;
        }
        return { data: { session: activeSession }, error: null };
      },
      exchangeCodeForSession: async (...args: any[]) => {
        const res = await mockExchangeCodeForSession(...args);
        if (res?.data?.session) activeSession = res.data.session;
        return res;
      },
      verifyOtp: async (...args: any[]) => {
        const res = await mockVerifyOtp(...args);
        if (res?.data?.session) activeSession = res.data.session;
        return res;
      },
    },
    from: (table: string) => fakeDb.client.from(table),
  }),
}));

vi.mock("@/lib/resume/storage", () => ({
  clearCandidateProfileMemoryCache: vi.fn(),
}));

const mockPhCapture = vi.hoisted(() => vi.fn());
vi.mock("@/lib/analytics/posthog", () => ({ phCapture: (...a: any[]) => mockPhCapture(...a) }));

vi.mock("@/lib/analytics/funnel", () => ({
  trackFunnelEvent: vi.fn(),
  // The callback page asks before it records anything: without this export the page throws on the import and the
  // sign-in redirects to the error path, which is how this mock failed once the consent gate landed.
  hasAnalyticsConsent: vi.fn(() => true),
}));

vi.mock("@/components/BrandIcon", () => ({
  default: () => null,
}));

import AuthCallbackPage from "../page";
import { trackFunnelEvent } from "@/lib/analytics/funnel";
import { __resetSignInOnceForTests } from "@/lib/analytics/signInOnce";

async function flushMicrotasks() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("AuthCallbackPage unmount while getSession is pending", () => {
  let root: Root | null = null;
  let container: HTMLElement | null = null;

  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    activeSession = null;
    globalThis.fetch = vi.fn(async (input: any) => {
      const url = String(input);
      if (url.includes("/api/account/status")) {
        const userId = activeSession?.user?.id;
        const completed = userId ? await checkAccountOnboardingCompleted(fakeDb.client, userId) : false;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            onboardingCompleted: completed,
            deletionPending: false,
          }),
        } as any;
      }
      return { ok: false, status: 404 } as any;
    }) as any;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    activeSession = null;
    if (root) {
      act(() => {
        root?.unmount();
      });
      root = null;
    }
    container?.remove();
    container = null;
    window.history.replaceState(null, "", "/auth/callback");
    vi.restoreAllMocks();
    mockReplace.mockReset();
    mockUnsubscribe.mockReset();
    mockGetSession.mockReset();
    mockExchangeCodeForSession.mockReset();
    mockVerifyOtp.mockReset();
    mockOnAuthStateChange.mockClear();
  });

  function mountPage() {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root!.render(createElement(AuthCallbackPage));
    });
  }

  it("creates no fallback timer and does not redirect when unmounted before getSession resolves", async () => {
    const pendingSession = deferred<{ data: { session: null } }>();
    mockGetSession.mockReturnValueOnce(pendingSession.promise);

    mountPage();
    expect(mockGetSession).toHaveBeenCalledTimes(1);

    const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");

    // Unmount runs cleanup while getSession() is still pending
    act(() => {
      root!.unmount();
    });
    root = null;
    expect(mockUnsubscribe).toHaveBeenCalledTimes(1);

    // Now resolve the delayed getSession()
    pendingSession.resolve({ data: { session: null } });
    await flushMicrotasks();

    expect(setTimeoutSpy).not.toHaveBeenCalled();
    expect(mockGetSession).toHaveBeenCalledTimes(1);
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it("creates no hash timer and avoids a second getSession call when unmounted with #access_token", async () => {
    window.history.replaceState(null, "", "/auth/callback#access_token=abc&refresh_token=xyz");
    const pendingSession = deferred<{ data: { session: null } }>();
    mockGetSession.mockReturnValueOnce(pendingSession.promise);

    mountPage();
    expect(mockGetSession).toHaveBeenCalledTimes(1);

    const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");

    // Cleanup runs while getSession is pending
    act(() => {
      root!.unmount();
    });
    root = null;

    pendingSession.resolve({ data: { session: null } });
    await flushMicrotasks();

    expect(setTimeoutSpy).not.toHaveBeenCalled();
    expect(mockGetSession).toHaveBeenCalledTimes(1);
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it("does not navigate when unmounted while exchangeCodeForSession is pending", async () => {
    window.history.replaceState(null, "", "/auth/callback?code=pkce_123");
    const pendingExchange = deferred<{ error: null }>();
    mockExchangeCodeForSession.mockReturnValueOnce(pendingExchange.promise);

    mountPage();
    expect(mockExchangeCodeForSession).toHaveBeenCalledWith("pkce_123");

    const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");

    act(() => {
      root!.unmount();
    });
    root = null;

    pendingExchange.resolve({ error: null });
    await flushMicrotasks();

    expect(setTimeoutSpy).not.toHaveBeenCalled();
    expect(mockReplace).not.toHaveBeenCalled();
  });
});

describe("AuthCallbackPage completion-aware redirect (email + Google, every success branch)", () => {
  let root: Root | null = null;
  let container: HTMLElement | null = null;
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    activeSession = null;
    globalThis.fetch = vi.fn(async (input: any) => {
      const url = String(input);
      if (url.includes("/api/account/status")) {
        const userId = activeSession?.user?.id;
        const completed = userId ? await checkAccountOnboardingCompleted(fakeDb.client, userId) : false;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            onboardingCompleted: completed,
            deletionPending: false,
          }),
        } as any;
      }
      return { ok: false, status: 404 } as any;
    }) as any;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    activeSession = null;
    if (root) {
      act(() => {
        root?.unmount();
      });
      root = null;
    }
    container?.remove();
    container = null;
    window.history.replaceState(null, "", "/auth/callback");
    vi.useRealTimers();
    mockReplace.mockReset();
    mockUnsubscribe.mockReset();
    mockGetSession.mockReset();
    mockExchangeCodeForSession.mockReset();
    mockVerifyOtp.mockReset();
    mockOnAuthStateChange.mockClear();
    fakeDb = createFakeSupabase();
  });

  function mountAt(url: string) {
    window.history.replaceState(null, "", url);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root!.render(createElement(AuthCallbackPage));
    });
  }

  async function settle() {
    for (let i = 0; i < 6; i++) await flushMicrotasks();
  }

  const session = (id: string) => ({ user: { id }, access_token: "t" });
  const pending = () => new Promise<never>(() => {});

  // Google OAuth and email PKCE links both land on /auth/callback?code=...; the provider only changes the label.
  for (const provider of ["email", "google"] as const) {
    it(`${provider} PKCE: a fresh identity goes to onboarding with the intended destination kept`, async () => {
      const user = fakeDb.signUp(`${provider}@example.test`);
      mockExchangeCodeForSession.mockResolvedValueOnce({ data: { session: session(user.id) }, error: null });
      mountAt("/auth/callback?code=c1&returnTo=%2Fjobs%2Fsaved");
      await settle();
      expect(mockReplace).toHaveBeenCalledTimes(1);
      expect(mockReplace).toHaveBeenCalledWith("/start?next=%2Fjobs%2Fsaved");
    });

    it(`${provider} PKCE: a completed account keeps its destination`, async () => {
      const user = fakeDb.signUp(`${provider}-done@example.test`);
      seedCompletedAccount(fakeDb, user.id);
      mockExchangeCodeForSession.mockResolvedValueOnce({ data: { session: session(user.id) }, error: null });
      mountAt("/auth/callback?code=c2&returnTo=%2Fjobs%2Fsaved");
      await settle();
      expect(mockReplace).toHaveBeenCalledTimes(1);
      expect(mockReplace).toHaveBeenCalledWith("/jobs/saved");
    });
  }

  it("PKCE: soft-deleted rows of a partially deleted identity never count as completed", async () => {
    const user = fakeDb.signUp("partial@example.test");
    fakeDb.insert("candidate_profiles", { user_id: user.id, confirmed_at: "2026-11-01", skills: ["x"], deleted_at: "2026-11-20" });
    fakeDb.insert("user_preferences", { user_id: user.id, onboarding_completed: true, deleted_at: "2026-11-20" });
    mockExchangeCodeForSession.mockResolvedValueOnce({ data: { session: session(user.id) }, error: null });
    mountAt("/auth/callback?code=c3");
    await settle();
    expect(mockReplace).toHaveBeenCalledWith("/start?next=%2Fjobs");
    expect(fakeDb.rowsOf("profiles")).toEqual([]); // login never writes completion
  });

  it("PKCE: an unsafe returnTo is replaced by /jobs before the onboarding decision", async () => {
    const user = fakeDb.signUp("unsafe@example.test");
    mockExchangeCodeForSession.mockResolvedValueOnce({ data: { session: session(user.id) }, error: null });
    mountAt("/auth/callback?code=c4&returnTo=%2F%2Fevil.example");
    await settle();
    expect(mockReplace).toHaveBeenCalledWith("/start?next=%2Fjobs");
  });

  it("Google PKCE: a NEW account that has not accepted the Terms goes to the accept page first, returnTo kept", async () => {
    const user = fakeDb.signUp("newgoogle@example.test");
    mockExchangeCodeForSession.mockResolvedValueOnce({
      data: { session: { access_token: "t", user: { id: user.id, created_at: "2026-12-07T03:00:00Z", user_metadata: {} } } },
      error: null,
    });
    mountAt("/auth/callback?code=t1&returnTo=%2Fjobs%2Fsaved");
    await settle();
    expect(mockReplace).toHaveBeenCalledTimes(1);
    expect(mockReplace).toHaveBeenCalledWith("/auth/accept-terms?returnTo=%2Fjobs%2Fsaved");
  });

  it("Google PKCE: a RETURNING account (created before the cutover) is not asked, normal onboarding rule applies", async () => {
    const user = fakeDb.signUp("oldgoogle@example.test");
    seedCompletedAccount(fakeDb, user.id);
    mockExchangeCodeForSession.mockResolvedValueOnce({
      data: { session: { access_token: "t", user: { id: user.id, created_at: "2026-11-01T00:00:00Z", user_metadata: {} } } },
      error: null,
    });
    mountAt("/auth/callback?code=t2&returnTo=%2Fjobs%2Fsaved");
    await settle();
    expect(mockReplace).toHaveBeenCalledTimes(1);
    expect(mockReplace).toHaveBeenCalledWith("/jobs/saved");
  });

  it("a new account that already accepted (email signup) is not asked", async () => {
    const user = fakeDb.signUp("accepted@example.test");
    seedCompletedAccount(fakeDb, user.id);
    mockExchangeCodeForSession.mockResolvedValueOnce({
      data: { session: { access_token: "t", user: { id: user.id, created_at: "2026-12-07T03:00:00Z", user_metadata: { terms_accepted_at: "2026-12-07T03:00:01Z" } } } },
      error: null,
    });
    mountAt("/auth/callback?code=t3&returnTo=%2Fjobs%2Fsaved");
    await settle();
    expect(mockReplace).toHaveBeenCalledWith("/jobs/saved");
  });

  it("PKCE error still goes to /login with the error and never checks onboarding", async () => {
    mockExchangeCodeForSession.mockResolvedValueOnce({ data: { session: null }, error: { message: "bad code" } });
    mountAt("/auth/callback?code=bad");
    await settle();
    expect(mockReplace).toHaveBeenCalledWith("/login?error=bad%20code");
    expect(fakeDb.calls).toEqual([]);
  });

  it("auth-state SIGNED_IN: no Supabase query runs inside the listener, one navigation to onboarding", async () => {
    const user = fakeDb.signUp("event@example.test");
    mockGetSession.mockReturnValueOnce(pending());
    mountAt("/auth/callback#access_token=a&refresh_token=r");
    const listener = (mockOnAuthStateChange.mock.calls[0] as unknown as [(e: string, s: unknown) => void])[0];
    act(() => listener("SIGNED_IN", session(user.id)));
    expect(fakeDb.calls).toEqual([]); // deferred out of the callback
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    await settle();
    act(() => listener("TOKEN_REFRESHED", session(user.id)));
    await settle();
    expect(mockReplace).toHaveBeenCalledTimes(1);
    expect(mockReplace).toHaveBeenCalledWith("/start?next=%2Fjobs");
  });

  it("existing-session fallback: a fresh identity goes to onboarding, a completed one to its destination", async () => {
    const fresh = fakeDb.signUp("existing-fresh@example.test");
    mockGetSession.mockResolvedValueOnce({ data: { session: session(fresh.id) } });
    mountAt("/auth/callback?returnTo=%2Fprofile");
    await settle();
    expect(mockReplace).toHaveBeenLastCalledWith("/start?next=%2Fprofile");

    act(() => root!.unmount());
    root = null;
    mockReplace.mockReset();
    const done = fakeDb.signUp("existing-done@example.test");
    seedCompletedAccount(fakeDb, done.id);
    mockGetSession.mockResolvedValueOnce({ data: { session: session(done.id) } });
    mountAt("/auth/callback?returnTo=%2Fprofile");
    await settle();
    expect(mockReplace).toHaveBeenCalledWith("/profile");
  });

  // Owner, 30 Dec 2026: "account delete karne ke baad firse agar auu to mujhe follow up demo dikhana chyiye after select
  // catagory". The demo's "tour taken" stamp lives in the browser and outlives the account, so a reader who deleted an
  // account and signed up again was told the tour was behind them. It is cleared on the one navigation that sends a new
  // account into the funnel - not on a page that may or may not load after it.
  it("a signup that lands in the funnel clears the browser's tour stamp", async () => {
    window.localStorage.setItem("cm.demo.tourDone.v1", "1");
    const fresh = fakeDb.signUp("stamp-clear@example.test");
    mockGetSession.mockResolvedValueOnce({ data: { session: session(fresh.id) } });
    mountAt("/auth/callback?returnTo=%2Fprofile");
    await settle();
    expect(mockReplace).toHaveBeenLastCalledWith("/start?next=%2Fprofile");
    expect(window.localStorage.getItem("cm.demo.tourDone.v1")).toBeNull();
  });

  it("leaves the stamp alone for a reader who is already onboarded", async () => {
    window.localStorage.setItem("cm.demo.tourDone.v1", "1");
    const done = fakeDb.signUp("stamp-kept@example.test");
    seedCompletedAccount(fakeDb, done.id);
    mockGetSession.mockResolvedValueOnce({ data: { session: session(done.id) } });
    mountAt("/auth/callback?returnTo=%2Fprofile");
    await settle();
    expect(mockReplace).toHaveBeenLastCalledWith("/profile");
    expect(window.localStorage.getItem("cm.demo.tourDone.v1")).toBe("1");
  });

  it("hash/magic link: the delayed session check applies the onboarding rule", async () => {
    vi.useFakeTimers();
    const user = fakeDb.signUp("magic@example.test");
    mockGetSession
      .mockResolvedValueOnce({ data: { session: null } })
      .mockResolvedValueOnce({ data: { session: session(user.id) } });
    mountAt("/auth/callback#access_token=a&refresh_token=r");
    await settle();
    await act(async () => {
      vi.advanceTimersByTime(1500);
    });
    await settle();
    expect(mockReplace).toHaveBeenCalledTimes(1);
    expect(mockReplace).toHaveBeenCalledWith("/start?next=%2Fjobs");
  });

  it("unmount while the onboarding check is pending: no navigation", async () => {
    const user = fakeDb.signUp("cancel@example.test");
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const realFrom = fakeDb.client.from;
    fakeDb.client.from = (t: string) => {
      const b = realFrom(t);
      const ms = b.maybeSingle;
      b.maybeSingle = async () => {
        await gate;
        return ms();
      };
      return b;
    };
    mockExchangeCodeForSession.mockResolvedValueOnce({ data: { session: session(user.id) }, error: null });
    mountAt("/auth/callback?code=c5");
    await settle();
    act(() => root!.unmount());
    root = null;
    release();
    await settle();
    expect(mockReplace).not.toHaveBeenCalled();
  });

  // Never an infinite spinner: every path ends in a redirect or the error state within ~10 seconds.
  describe("10 second deadline", () => {
    const errorState = () => container?.querySelector('[data-testid="auth-callback-error"]');
    async function advance(ms: number) {
      await act(async () => {
        vi.advanceTimersByTime(ms);
      });
      await settle();
    }

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    });

    for (const provider of ["email", "google"] as const) {
      it(`${provider}: a code exchange that never settles ends in the error state with Back to sign in`, async () => {
        mockExchangeCodeForSession.mockReturnValueOnce(pending());
        mountAt(`/auth/callback?code=${provider}-stuck`);
        await settle();
        await advance(9_900);
        expect(errorState()).toBeFalsy();
        expect(container?.querySelector('[role="status"]')).toBeTruthy();
        await advance(200);
        const link = errorState()?.querySelector("a");
        expect(link?.textContent).toBe("Back to sign in");
        expect(link?.getAttribute("href")).toBe("/login");
        expect(container?.querySelector('[role="status"]')).toBeFalsy();
        expect(mockReplace).not.toHaveBeenCalled();
      });
    }

    it("signed in but the post-sign-in status lookup never answers: fails closed to onboarding at the deadline", async () => {
      const user = fakeDb.signUp("slow@example.test");
      globalThis.fetch = vi.fn(() => pending()) as any;
      mockExchangeCodeForSession.mockResolvedValueOnce({ data: { session: session(user.id) }, error: null });
      mountAt("/auth/callback?code=slow&returnTo=%2Fjobs%2Fsaved");
      await settle();
      expect(mockReplace).not.toHaveBeenCalled();
      await advance(10_000);
      expect(mockReplace).toHaveBeenCalledTimes(1);
      expect(mockReplace).toHaveBeenCalledWith("/start?next=%2Fjobs%2Fsaved");
      expect(errorState()).toBeFalsy();
    });

    it("a thrown session read (no code) goes back to /login at once, not to the error state", async () => {
      // Owner report 13 Dec: an unexpected failure used to leave the reader on a full-page error with a "Back to
      // sign in" link - the same destination, one click later. It now redirects there directly, with the retry copy
      // this page already uses and the page they were trying to reach.
      mockGetSession.mockRejectedValueOnce(new Error("Load failed"));
      mountAt("/auth/callback");
      await settle();
      expect(errorState()).toBeFalsy();
      expect(mockReplace).toHaveBeenCalledTimes(1);
      const dest = String(mockReplace.mock.calls[0][0]);
      expect(dest.startsWith("/login?returnTo=%2Fjobs&error=")).toBe(true);
      expect(decodeURIComponent(dest)).toContain("Could not complete sign-in. Please try again.");
      await advance(10_000);
      expect(mockReplace).toHaveBeenCalledTimes(1);
    });

    it("a provider error (stale OAuth state) goes back to /login with the returnTo kept", async () => {
      // Owner report 13 Dec, Irfan Khan: two tabs, one callback consumed, the other came back with
      // ?error=bad_oauth_state and the reader was left on a full-page error. The state error is recoverable by
      // signing in again, so it returns to /login with the retry copy and the page they were heading for.
      mountAt("/auth/callback?error=bad_oauth_state&error_description=OAuth%20state%20not%20found%20or%20expired&returnTo=%2Fprofile");
      await settle();
      expect(errorState()).toBeFalsy();
      expect(mockReplace).toHaveBeenCalledTimes(1);
      const dest = String(mockReplace.mock.calls[0][0]);
      expect(dest.startsWith("/login?returnTo=%2Fprofile&error=")).toBe(true);
      expect(decodeURIComponent(dest)).toContain("Could not complete sign-in. Please try again.");
      await advance(10_000);
      expect(mockReplace).toHaveBeenCalledTimes(1);
    });

    it("records the provider error code, and only the code", async () => {
      // The console line was the only record and nothing collects console.error, so this failure was unmeasurable.
      mockPhCapture.mockClear();
      mountAt("/auth/callback?error=bad_oauth_state&error_description=OAuth%20state%20not%20found%20or%20expired&provider=google&returnTo=%2Fprofile");
      await settle();
      expect(mockPhCapture).toHaveBeenCalledTimes(1);
      const [name, props] = mockPhCapture.mock.calls[0];
      expect(name).toBe("auth_callback_provider_error");
      expect(props.error).toBe("bad_oauth_state");
      expect(props.provider).toBe("google");
      // The description can carry a URL with a state value in it, and a state is a credential fragment.
      expect(JSON.stringify(props)).not.toContain("OAuth state not found");
    });

    it("records nothing on a sign-in that succeeds", async () => {
      mockPhCapture.mockClear();
      mountAt("/auth/callback");
      await settle();
      expect(mockPhCapture.mock.calls.filter((c) => c[0] === "auth_callback_provider_error")).toHaveLength(0);
    });

    it("a late answer after the deadline never causes a second navigation", async () => {
      const user = fakeDb.signUp("late@example.test");
      let answer!: (v: any) => void;
      globalThis.fetch = vi.fn(() => new Promise((r) => (answer = r))) as any;
      mockExchangeCodeForSession.mockResolvedValueOnce({ data: { session: session(user.id) }, error: null });
      mountAt("/auth/callback?code=late");
      await settle();
      await advance(10_000);
      answer({ ok: true, status: 200, json: async () => ({ onboardingCompleted: true, deletionPending: false }) });
      await settle();
      expect(mockReplace).toHaveBeenCalledTimes(1);
    });
  });

  it("code already exchanged by the client itself: the duplicate exchange error still signs the user in", async () => {
    const user = fakeDb.signUp("dup@example.test");
    seedCompletedAccount(fakeDb, user.id);
    mockExchangeCodeForSession.mockResolvedValueOnce({
      data: { session: null },
      error: { message: "PKCE code verifier not found in storage" },
    });
    mockGetSession.mockResolvedValueOnce({ data: { session: session(user.id) }, error: null });
    mountAt("/auth/callback?code=used&returnTo=%2Fjobs");
    await settle();
    expect(mockReplace).toHaveBeenCalledTimes(1);
    expect(mockReplace).not.toHaveBeenCalledWith(expect.stringContaining("/login?error"));
  });
});

describe("AuthCallbackPage token_hash confirmation and link-unusable recovery", () => {
  let root: Root | null = null;
  let container: HTMLElement | null = null;
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    activeSession = null;
    globalThis.fetch = vi.fn(async (input: any) => {
      const url = String(input);
      if (url.includes("/api/account/status")) {
        const userId = activeSession?.user?.id;
        const completed = userId ? await checkAccountOnboardingCompleted(fakeDb.client, userId) : false;
        return {
          ok: true,
          status: 200,
          json: async () => ({ onboardingCompleted: completed, deletionPending: false }),
        } as any;
      }
      return { ok: false, status: 404 } as any;
    }) as any;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    activeSession = null;
    if (root) {
      act(() => {
        root?.unmount();
      });
      root = null;
    }
    container?.remove();
    container = null;
    window.history.replaceState(null, "", "/auth/callback");
    vi.useRealTimers();
    mockReplace.mockReset();
    mockUnsubscribe.mockReset();
    mockGetSession.mockReset();
    mockExchangeCodeForSession.mockReset();
    mockVerifyOtp.mockReset();
    mockOnAuthStateChange.mockClear();
    fakeDb = createFakeSupabase();
  });

  function mountAt(url: string) {
    window.history.replaceState(null, "", url);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root!.render(createElement(AuthCallbackPage));
    });
  }

  async function settle() {
    for (let i = 0; i < 6; i++) await flushMicrotasks();
  }

  const session = (id: string) => ({ user: { id }, access_token: "t" });

  it("token_hash: verifyOtp success signs in without any stored verifier", async () => {
    const user = fakeDb.signUp("hash@example.test");
    seedCompletedAccount(fakeDb, user.id);
    mockVerifyOtp.mockResolvedValueOnce({ data: { session: session(user.id) }, error: null });
    mountAt("/auth/callback?token_hash=abc123&type=email&returnTo=%2Fjobs");
    await settle();
    expect(mockVerifyOtp).toHaveBeenCalledWith({ token_hash: "abc123", type: "email" });
    expect(mockExchangeCodeForSession).not.toHaveBeenCalled();
    expect(mockReplace).toHaveBeenCalledWith("/jobs");
  });

  it("signup_completed: a returning user's SIGNED_IN through the callback is not a signup", async () => {
    localStorage.clear();
    __resetSignInOnceForTests();
    vi.mocked(trackFunnelEvent).mockClear();
    const user = fakeDb.signUp("back@example.test");
    seedCompletedAccount(fakeDb, user.id);
    mockGetSession.mockReturnValueOnce(new Promise<never>(() => {}));
    mountAt("/auth/callback#access_token=a&refresh_token=r");
    const listener = (mockOnAuthStateChange.mock.calls[0] as unknown as [(e: string, s: unknown) => void])[0];
    const old = new Date(Date.now() - 86_400_000 * 20).toISOString();
    act(() => listener("SIGNED_IN", { user: { id: user.id, created_at: old, last_sign_in_at: new Date().toISOString() }, access_token: "t" }));
    await settle();
    expect(trackFunnelEvent).not.toHaveBeenCalledWith("signup_completed", expect.anything());
  });

  it("signup_completed: a new account is reported once even when verifyOtp and SIGNED_IN both fire", async () => {
    localStorage.clear();
    __resetSignInOnceForTests();
    vi.mocked(trackFunnelEvent).mockClear();
    const user = fakeDb.signUp("brandnew@example.test");
    const t = new Date().toISOString();
    const sess = { user: { id: user.id, created_at: t, last_sign_in_at: t }, access_token: "t" };
    mockVerifyOtp.mockResolvedValueOnce({ data: { session: sess }, error: null });
    mountAt("/auth/callback?token_hash=abc123&type=email");
    const listener = (mockOnAuthStateChange.mock.calls[0] as unknown as [(e: string, s: unknown) => void])[0];
    act(() => listener("SIGNED_IN", sess));
    await settle();
    const calls = vi.mocked(trackFunnelEvent).mock.calls.filter((c) => c[0] === "signup_completed");
    expect(calls).toHaveLength(1);
  });

  it("token_hash: uses the destination the sign-up carried when the emailed link comes back without one", async () => {
    // Owner walk, 19 Dec 2026 on cac71e89: the link came back as /auth/callback with no returnTo, the callback's own
    // default (/jobs) took over, and the reader landed on payment with the category and the demo skipped. The sign-up
    // writes the destination to a cookie as well; this is that cookie being read, and cleared once it is used.
    const user = fakeDb.signUp("carried@example.test");
    mockVerifyOtp.mockResolvedValueOnce({ data: { session: session(user.id) }, error: null });
    document.cookie = `cm_signup_next=${encodeURIComponent("/demo?demo=1")}; path=/`;
    mountAt("/auth/callback?token_hash=abc123&type=email");
    await settle();
    expect(mockReplace).toHaveBeenCalledWith("/start?next=%2Fdemo%3Fdemo%3D1");
    expect(document.cookie).not.toContain("cm_signup_next=");
  });

  it("token_hash: a destination the link does name wins over the cookie", async () => {
    const user = fakeDb.signUp("named@example.test");
    seedCompletedAccount(fakeDb, user.id);
    mockVerifyOtp.mockResolvedValueOnce({ data: { session: session(user.id) }, error: null });
    document.cookie = `cm_signup_next=${encodeURIComponent("/demo?demo=1")}; path=/`;
    mountAt("/auth/callback?token_hash=abc123&type=email&returnTo=%2Fjobs");
    await settle();
    expect(mockReplace).toHaveBeenCalledWith("/jobs");
    document.cookie = "cm_signup_next=; path=/; max-age=0";
  });

  it("token_hash: a non-email OTP type is rejected locally with the recovery message", async () => {
    mountAt("/auth/callback?token_hash=abc123&type=bogus");
    await settle();
    expect(mockVerifyOtp).not.toHaveBeenCalled();
    expect(mockReplace).toHaveBeenCalledWith(expect.stringMatching(/^\/signup\?error=/));
  });

  it("token_hash: an expired token gets the friendly recovery message, not the raw SDK error", async () => {
    mockVerifyOtp.mockResolvedValueOnce({
      data: { session: null },
      error: { message: "Token has expired or is invalid" },
    });
    mountAt("/auth/callback?token_hash=abc123&type=email");
    await settle();
    expect(mockReplace).toHaveBeenCalledTimes(1);
    const dest = mockReplace.mock.calls[0][0] as string;
    expect(dest.startsWith("/signup?error=")).toBe(true);
    expect(dest).not.toContain("Token%20has%20expired");
    expect(decodeURIComponent(dest)).toContain("different browser");
  });

  it("PKCE: a missing verifier error recovers on /signup with friendly copy, not the raw SDK text", async () => {
    mockExchangeCodeForSession.mockResolvedValueOnce({
      data: { session: null },
      error: { message: "PKCE code verifier not found in storage" },
    });
    mockGetSession.mockResolvedValueOnce({ data: { session: null }, error: null });
    mountAt("/auth/callback?code=stale");
    await settle();
    expect(mockReplace).toHaveBeenCalledTimes(1);
    const dest = mockReplace.mock.calls[0][0] as string;
    expect(dest.startsWith("/signup?error=")).toBe(true);
    expect(decodeURIComponent(dest)).not.toContain("code verifier");
    expect(decodeURIComponent(dest)).toContain("different browser");
  });

  it("PKCE: unrelated exchange errors keep going to /login unchanged", async () => {
    mockExchangeCodeForSession.mockResolvedValueOnce({ data: { session: null }, error: { message: "bad code" } });
    mockGetSession.mockResolvedValueOnce({ data: { session: null }, error: null });
    mountAt("/auth/callback?code=bad");
    await settle();
    expect(mockReplace).toHaveBeenCalledWith(`/login?error=${encodeURIComponent("bad code")}`);
  });

  it("PKCE: an OAuth invalid_grant failure never reroutes to the signup verification copy", async () => {
    mockExchangeCodeForSession.mockResolvedValueOnce({
      data: { session: null },
      error: { message: "invalid_grant: Invalid login credentials" },
    });
    mockGetSession.mockResolvedValueOnce({ data: { session: null }, error: null });
    mountAt("/auth/callback?code=oauth_failed");
    await settle();
    expect(mockReplace).toHaveBeenCalledTimes(1);
    const dest = mockReplace.mock.calls[0][0] as string;
    expect(dest.startsWith("/login?error=")).toBe(true);
    expect(decodeURIComponent(dest)).not.toContain("different browser");
  });

  it("token_hash: a null session without an error fails closed instead of routing as signed in", async () => {
    mockVerifyOtp.mockResolvedValueOnce({ data: { session: null, user: null }, error: null });
    mountAt("/auth/callback?token_hash=abc123&type=email");
    await settle();
    expect(mockReplace).toHaveBeenCalledWith(
      `/login?error=${encodeURIComponent("Could not authenticate session. Please try again.")}`
    );
  });
});
