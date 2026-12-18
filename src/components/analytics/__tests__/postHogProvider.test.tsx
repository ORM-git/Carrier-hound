// @vitest-environment jsdom
// PostHogProvider: consent-gated init, one pageview per route change, session mirror
// (identify + login/signup_completed on sign-in, reset on sign-out). posthog-js and the
// facade are mocked; this tests the wiring only.
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";

const mocks = vi.hoisted(() => ({
  facade: {
    afterLoadAndIdle: vi.fn(),
    initPostHog: vi.fn(),
    phCapture: vi.fn(),
    phRegister: vi.fn(),
    analyticsAllowed: vi.fn(),
    phIdentify: vi.fn(),
    phReset: vi.fn(),
    internalTrafficProperties: vi.fn(),
    internalSessionIsInternal: vi.fn(),
  },
  nav: { pathname: "/jobs", search: "" },
  auth: { cb: null as null | ((event: string, session: any) => void), session: null as any },
  unsubscribe: vi.fn(),
}));
const facade = mocks.facade;
vi.mock("@/lib/analytics/posthog", () => mocks.facade);

vi.mock("next/navigation", () => ({
  usePathname: () => mocks.nav.pathname,
  useSearchParams: () => new URLSearchParams(mocks.nav.search),
}));

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: {
      onAuthStateChange: (cb: (event: string, session: any) => void) => {
        mocks.auth.cb = cb;
        return { data: { subscription: { unsubscribe: mocks.unsubscribe } } };
      },
      getSession: async () => ({ data: { session: mocks.auth.session } }),
    },
  }),
}));

import PostHogProvider from "../PostHogProvider";
import { __resetSignInOnceForTests } from "@/lib/analytics/signInOnce";

const flush = () => act(async () => {});

const nav = mocks.nav;
const setNav = (pathname: string, search = "") => {
  mocks.nav.pathname = pathname;
  mocks.nav.search = search;
};
const authCb = (...a: [string, any]) => mocks.auth.cb?.(...a);

beforeEach(() => {
  setNav("/jobs");
  mocks.auth.cb = null;
  mocks.auth.session = null;
  Object.values(facade).forEach((f) => f.mockReset());
  // The provider shell defers the inner mount until load+idle; resolve immediately in tests.
  facade.afterLoadAndIdle.mockResolvedValue(undefined);
  facade.analyticsAllowed.mockReturnValue(true);
  facade.initPostHog.mockResolvedValue({ fake: "client" });
  // A customer by default: the facade returns no marker, so identify carries no properties.
  facade.internalTrafficProperties.mockResolvedValue({});
  // And the server, which holds the rest of the list, says this session is not one of ours.
  facade.internalSessionIsInternal.mockResolvedValue(false);
  mocks.unsubscribe.mockReset();
  localStorage.clear();
  __resetSignInOnceForTests();
});
afterEach(() => {
  cleanup();
  // My attribution test moves the jsdom URL; put it back so later tests see a clean one.
  window.history.replaceState({}, "", "/");
});

describe("PostHogProvider", () => {
  it("initializes on mount and captures one pageview for the current route", async () => {
    render(<PostHogProvider />);
    await flush();
    expect(facade.initPostHog).toHaveBeenCalledTimes(1);
    expect(facade.phCapture).toHaveBeenCalledTimes(1);
    const [event, props] = facade.phCapture.mock.calls[0];
    expect(event).toBe("$pageview");
    expect(props.$current_url).toMatch(/\/jobs$/);
  });

  it("registers the arriving campaign before the session's first pageview", async () => {
    // An ad click: the landing URL carries the campaign and this browser has not stored one yet.
    window.history.replaceState({}, "", "/?utm_source=ig&utm_medium=paid&utm_campaign=120256343375790029");
    sessionStorage.clear();
    setNav("/");

    const order: string[] = [];
    facade.phRegister.mockImplementation((props: Record<string, string>) => {
      order.push(`register:${props.utm_source}`);
    });
    facade.phCapture.mockImplementation((event: string) => {
      order.push(`capture:${event}`);
    });

    render(<PostHogProvider />);
    await flush();

    // The campaign reaches the facade, so posthog-js applies it to the whole session.
    expect(facade.phRegister).toHaveBeenCalledWith({
      utm_source: "ig",
      utm_medium: "paid",
      utm_campaign: "120256343375790029",
    });
    // And it lands before the first pageview, which is the ad click itself.
    expect(order[0]).toBe("register:ig");
    const firstPageview = order.indexOf("capture:$pageview");
    expect(firstPageview).toBeGreaterThan(0);
    // That first pageview still carries the campaign in its own URL property.
    expect(facade.phCapture.mock.calls[0][0]).toBe("$pageview");
    expect(facade.phCapture.mock.calls[0][1].$current_url).toContain("utm_campaign=120256343375790029");
  });

  it("captures a pageview on route change, but never twice for the same URL", async () => {
    const { rerender } = render(<PostHogProvider />);
    await flush();
    setNav("/pricing");
    rerender(<PostHogProvider />);
    await flush();
    setNav("/pricing");
    rerender(<PostHogProvider />);
    await flush();
    const urls = facade.phCapture.mock.calls.filter(([e]) => e === "$pageview").map(([, p]) => p.$current_url);
    expect(urls).toHaveLength(2);
    expect(urls[1]).toMatch(/\/pricing$/);
  });

  it("does not initialize before consent exists, and boots when consent is granted", async () => {
    facade.initPostHog.mockResolvedValueOnce(null).mockResolvedValue({ fake: "client" });
    render(<PostHogProvider />);
    await flush();
    expect(facade.phCapture).not.toHaveBeenCalled();
    await act(async () => {
      window.dispatchEvent(new Event("cm_cookie_consent_updated"));
    });
    expect(facade.initPostHog).toHaveBeenCalledTimes(2);
    expect(facade.phCapture).toHaveBeenCalledWith("$pageview", expect.anything());
  });

  it("records the signup on the page load after an OAuth callback, where the sign-in itself was never captured", async () => {
    // Google hands the visitor to /auth/callback, which exchanges the code and replaces the route with
    // /onboarding inside a second, while PostHog only initializes after load + idle. The user object carries no
    // last_sign_in_at, so the first-sign-in test used to call this a login, and nothing was ever sent.
    mocks.auth.session = { user: { id: "oauth-1", created_at: new Date().toISOString(), last_sign_in_at: null } };
    render(<PostHogProvider />);
    await flush();
    expect(facade.phIdentify).toHaveBeenCalledWith("oauth-1");
    expect(facade.phCapture).toHaveBeenCalledWith("signup_completed", expect.objectContaining({ $insert_id: expect.stringMatching(/^signup:/) }));
  });

  it("does not spend the sign-in claim when tracking cannot send yet", async () => {
    facade.analyticsAllowed.mockReturnValue(false);
    render(<PostHogProvider />);
    await flush();
    act(() =>
      authCb("SIGNED_IN", {
        user: { id: "u-late", created_at: new Date().toISOString(), last_sign_in_at: new Date().toISOString() },
      })
    );
    await flush();
    expect(facade.phCapture).not.toHaveBeenCalledWith("signup_completed", expect.anything());
    expect(localStorage.getItem("cm_signin_seen:posthog")).toBeNull();
  });

  it("an established user signing in is identified by id and recorded as a login", async () => {
    render(<PostHogProvider />);
    await flush();
    const oldUser = { id: "u-old", created_at: new Date(Date.now() - 86400_000 * 30).toISOString() };
    act(() => authCb?.("SIGNED_IN", { user: oldUser }));
    await flush();
    expect(facade.phIdentify).toHaveBeenCalledWith("u-old");
    expect(facade.phCapture).toHaveBeenCalledWith("login", expect.objectContaining({ $insert_id: expect.stringMatching(/^login:/) }));
  });

  // 18 Dec: signup_completed fired 252 times for 119 people in a week, one person 21 times in 1.5 seconds across
  // /jobs, /login, /auth/callback and /. The claim that should stop it is per browser and dies with localStorage, so
  // every page load inside the two-minute signup window fired again. The count is now made right where it is counted:
  // one $insert_id per account, which PostHog collapses. This case reproduces the storage-blocked reload and asserts
  // the two fires carry the SAME key, which is the only thing that makes them one event.
  it("sends the same $insert_id for every fire of one account's signup, so repeats count once", async () => {
    const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("storage blocked");
    });
    const user = { id: "u-repeat", created_at: new Date().toISOString(), last_sign_in_at: null };

    // First load.
    mocks.auth.session = { user };
    const first = render(<PostHogProvider />);
    await flush();
    await flush();
    first.unmount();

    // A reload with the in-memory claim gone and storage still blocked: the browser-side claim cannot stop it.
    __resetSignInOnceForTests();
    mocks.auth.session = { user };
    const second = render(<PostHogProvider />);
    await flush();
    await flush();
    second.unmount();

    setItem.mockRestore();

    const keys = facade.phCapture.mock.calls
      .filter((c) => c[0] === "signup_completed")
      .map((c) => (c[1] as any)?.$insert_id);
    expect(keys.length).toBeGreaterThan(1);
    expect(new Set(keys).size).toBe(1);
    expect(keys[0]).toBe("signup:u-repeat");
  });

  it("a just-created user signing in is recorded as signup_completed", async () => {
    render(<PostHogProvider />);
    await flush();
    const t = new Date(Date.now() - 30_000).toISOString();
    const freshUser = { id: "u-new", created_at: t, last_sign_in_at: t };
    act(() => authCb?.("SIGNED_IN", { user: freshUser }));
    await flush();
    expect(facade.phIdentify).toHaveBeenCalledWith("u-new");
    expect(facade.phCapture).toHaveBeenCalledWith("signup_completed", expect.objectContaining({ $insert_id: expect.stringMatching(/^signup:/) }));
  });

  it("repeated SIGNED_IN for the same sign-in (refocus, session recovery) records login once", async () => {
    render(<PostHogProvider />);
    await flush();
    const user = {
      id: "u-old",
      created_at: new Date(Date.now() - 86400_000 * 30).toISOString(),
      last_sign_in_at: new Date(Date.now() - 60_000).toISOString(),
    };
    for (let i = 0; i < 3; i++) act(() => authCb?.("SIGNED_IN", { user }));
    await flush();
    expect(facade.phCapture.mock.calls.filter((c) => c[0] === "login")).toHaveLength(1);
    // a genuinely newer sign-in is recorded again
    act(() => authCb?.("SIGNED_IN", { user: { ...user, last_sign_in_at: new Date().toISOString() } }));
    await flush();
    expect(facade.phCapture.mock.calls.filter((c) => c[0] === "login")).toHaveLength(2);
  });

  it("signup_completed fires once for a new account, and not for a young account logging in again later", async () => {
    render(<PostHogProvider />);
    await flush();
    const created = new Date(Date.now() - 5 * 60_000).toISOString();
    const first = { id: "u-new", created_at: created, last_sign_in_at: created };
    for (let i = 0; i < 3; i++) act(() => authCb?.("SIGNED_IN", { user: first }));
    await flush();
    expect(facade.phCapture.mock.calls.filter((c) => c[0] === "signup_completed")).toHaveLength(1);
    // 5 minutes old but this is a later sign-in (last_sign_in_at moved on): a login, not a signup
    act(() => authCb?.("SIGNED_IN", { user: { ...first, last_sign_in_at: new Date().toISOString() } }));
    await flush();
    expect(facade.phCapture.mock.calls.filter((c) => c[0] === "signup_completed")).toHaveLength(1);
    expect(facade.phCapture.mock.calls.filter((c) => c[0] === "login")).toHaveLength(1);
  });

  it("an internal account is identified with the marker, and the address itself is never passed", async () => {
    facade.internalTrafficProperties.mockResolvedValue({ $internal_or_test_user: true });
    render(<PostHogProvider />);
    await flush();
    const email = "someone@careermonke.com";
    const user = { id: "u-owner", email, created_at: new Date(Date.now() - 86400_000 * 30).toISOString() };
    act(() => authCb?.("SIGNED_IN", { user }));
    await flush();
    expect(facade.internalTrafficProperties).toHaveBeenCalledWith(email);
    expect(facade.phIdentify).toHaveBeenCalledWith("u-owner", { $internal_or_test_user: true });
    expect(JSON.stringify(facade.phIdentify.mock.calls)).not.toContain(email);
  });

  it("identifies and records the sign-in even when the internal-traffic digest rejects", async () => {
    facade.internalTrafficProperties.mockRejectedValue(new Error("crypto unavailable"));
    render(<PostHogProvider />);
    await flush();
    const user = { id: "u-customer", email: "buyer@example.com", created_at: new Date(Date.now() - 86400_000 * 30).toISOString() };
    act(() => authCb?.("SIGNED_IN", { user }));
    await flush();
    expect(facade.phIdentify).toHaveBeenCalledWith("u-customer");
    expect(facade.phCapture).toHaveBeenCalledWith("login", expect.objectContaining({ $insert_id: expect.stringMatching(/^login:/) }));
  });

  it("marks an existing session on INITIAL_SESSION without claiming a sign-in", async () => {
    facade.internalTrafficProperties.mockResolvedValue({ $internal_or_test_user: true });
    render(<PostHogProvider />);
    await flush();
    const user = { id: "u-owner2", email: "owner@careermonke.com", created_at: new Date(Date.now() - 86400_000 * 30).toISOString() };
    act(() => authCb?.("INITIAL_SESSION", { user }));
    await flush();
    expect(facade.phIdentify).toHaveBeenCalledWith("u-owner2");
    expect(facade.phIdentify).toHaveBeenCalledWith("u-owner2", { $internal_or_test_user: true });
    expect(facade.phCapture).not.toHaveBeenCalledWith("login");
    expect(facade.phCapture).not.toHaveBeenCalledWith("signup_completed", expect.anything());
  });

  it("asks the server about the addresses the browser cannot know, and marks the person when it says internal", async () => {
    facade.internalTrafficProperties.mockResolvedValue({});
    facade.internalSessionIsInternal.mockResolvedValue(true);
    render(<PostHogProvider />);
    await flush();
    const user = { id: "u-team", email: "teammate@example.com", created_at: new Date(Date.now() - 86400_000 * 30).toISOString() };
    act(() => authCb?.("SIGNED_IN", { user }));
    await flush();
    expect(facade.internalSessionIsInternal).toHaveBeenCalledTimes(1);
    expect(facade.phIdentify).toHaveBeenCalledWith("u-team", { $internal_or_test_user: true });
    expect(JSON.stringify(facade.phIdentify.mock.calls)).not.toContain(user.email);
  });

  it("leaves a customer unmarked when the server says the session is not ours", async () => {
    render(<PostHogProvider />);
    await flush();
    const user = { id: "u-buyer", email: "buyer@example.com", created_at: new Date(Date.now() - 86400_000 * 30).toISOString() };
    act(() => authCb?.("SIGNED_IN", { user }));
    await flush();
    expect(facade.internalSessionIsInternal).toHaveBeenCalledTimes(1);
    expect(facade.phIdentify.mock.calls).toEqual([["u-buyer"]]);
  });

  it("sign-out resets the anonymous identity, and unmount unsubscribes", async () => {
    const { unmount } = render(<PostHogProvider />);
    await flush();
    act(() => authCb?.("SIGNED_OUT", null));
    expect(facade.phReset).toHaveBeenCalledTimes(1);
    unmount();
    expect(mocks.unsubscribe).toHaveBeenCalledTimes(1);
  });

  it("skips _next and api routes", async () => {
    setNav("/api/track");
    render(<PostHogProvider />);
    await flush();
    expect(facade.phCapture).not.toHaveBeenCalled();
  });
});
