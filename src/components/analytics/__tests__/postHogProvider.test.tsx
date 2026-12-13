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
    phIdentify: vi.fn(),
    phReset: vi.fn(),
    internalTrafficProperties: vi.fn(),
    internalSessionIsInternal: vi.fn(),
  },
  nav: { pathname: "/jobs", search: "" },
  auth: { cb: null as null | ((event: string, session: any) => void) },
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
    },
  }),
}));

import PostHogProvider from "../PostHogProvider";
import { __resetSignInOnceForTests } from "@/lib/analytics/signInOnce";

const flush = () => act(async () => {});
const captures = (name: string) => facade.phCapture.mock.calls.filter(([e]) => e === name);

const nav = mocks.nav;
const setNav = (pathname: string, search = "") => {
  mocks.nav.pathname = pathname;
  mocks.nav.search = search;
};
const authCb = (...a: [string, any]) => mocks.auth.cb?.(...a);

beforeEach(() => {
  setNav("/jobs");
  mocks.auth.cb = null;
  Object.values(facade).forEach((f) => f.mockReset());
  // The provider shell defers the inner mount until load+idle; resolve immediately in tests.
  facade.afterLoadAndIdle.mockResolvedValue(undefined);
  facade.initPostHog.mockResolvedValue({ fake: "client" });
  // A customer by default: the facade returns no marker, so identify carries no properties.
  facade.internalTrafficProperties.mockResolvedValue({});
  // And the server, which holds the rest of the list, says this session is not one of ours.
  facade.internalSessionIsInternal.mockResolvedValue(false);
  mocks.unsubscribe.mockReset();
  localStorage.clear();
  __resetSignInOnceForTests();
});
afterEach(cleanup);

describe("PostHogProvider", () => {
  it("initializes on mount and captures one pageview for the current route", async () => {
    render(<PostHogProvider />);
    await flush();
    expect(facade.initPostHog).toHaveBeenCalledTimes(1);
    const pageviews = facade.phCapture.mock.calls.filter(([e]) => e === "$pageview");
    expect(pageviews).toHaveLength(1);
    const [, props] = pageviews[0];
    expect(props.$current_url).toMatch(/\/jobs$/);
    // Every pageview carries the referring domain, so the channel is attached where it happened.
    expect(props.$referring_domain).toBe("$direct");
  });

  it("starts a session once, with its count, and not again on the next route", async () => {
    const { rerender } = render(<PostHogProvider />);
    await flush();
    expect(captures("session_started")).toEqual([
      ["session_started", { session_count: 1, is_returning: false, landing_path: "/jobs" }],
    ]);
    setNav("/pricing");
    rerender(<PostHogProvider />);
    await flush();
    expect(captures("session_started")).toHaveLength(1);
    // a direct visit has nothing to attribute, so no landing_viewed and no return_visit
    expect(captures("landing_viewed")).toHaveLength(0);
    expect(captures("return_visit")).toHaveLength(0);
  });

  it("captures landing_viewed with the campaign parameters the visit arrived with", async () => {
    window.history.replaceState(null, "", "/?utm_source=bing&utm_medium=cpc&utm_campaign=launch");
    sessionStorage.clear();
    render(<PostHogProvider />);
    await flush();
    expect(captures("landing_viewed")).toEqual([
      [
        "landing_viewed",
        {
          landing_path: "/jobs",
          referrer_domain: "$direct",
          utm_source: "bing",
          utm_medium: "cpc",
          utm_campaign: "launch",
          is_returning: false,
        },
      ],
    ]);
    const pageview = facade.phCapture.mock.calls.find(([e]) => e === "$pageview");
    expect(pageview?.[1].$utm_source).toBe("bing");
    window.history.replaceState(null, "", "/jobs");
  });

  it("reports a return visit when this browser comes back on a later day", async () => {
    // an earlier session, two days ago
    const twoDaysAgo = Date.now() - 2 * 24 * 60 * 60 * 1000;
    localStorage.setItem(
      "cm_session_state",
      JSON.stringify({ id: "s-old", startedAt: twoDaysAgo, lastSeenAt: twoDaysAgo, pageCount: 3, sessionCount: 1 }),
    );
    render(<PostHogProvider />);
    await flush();
    expect(captures("return_visit")).toEqual([
      ["return_visit", { days_since_last_visit: 2, session_count: 2 }],
    ]);
  });

  it("reports the session's length and page count when the page is hidden for good", async () => {
    render(<PostHogProvider />);
    await flush();
    act(() => {
      window.dispatchEvent(new Event("pagehide"));
    });
    const ended = captures("session_ended");
    expect(ended).toHaveLength(1);
    expect(ended[0][1].page_count).toBe(1);
    expect(typeof ended[0][1].duration_ms).toBe("number");
    // a second hide (visibilitychange after pagehide) must not report the session twice
    act(() => {
      Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(captures("session_ended")).toHaveLength(1);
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

  it("an established user signing in is identified by id and recorded as a login", async () => {
    render(<PostHogProvider />);
    await flush();
    const oldUser = { id: "u-old", created_at: new Date(Date.now() - 86400_000 * 30).toISOString() };
    act(() => authCb?.("SIGNED_IN", { user: oldUser }));
    await flush();
    expect(facade.phIdentify).toHaveBeenCalledWith("u-old");
    expect(facade.phCapture).toHaveBeenCalledWith("login");
  });

  it("a just-created user signing in is recorded as signup_completed", async () => {
    render(<PostHogProvider />);
    await flush();
    const t = new Date(Date.now() - 30_000).toISOString();
    const freshUser = { id: "u-new", created_at: t, last_sign_in_at: t };
    act(() => authCb?.("SIGNED_IN", { user: freshUser }));
    await flush();
    expect(facade.phIdentify).toHaveBeenCalledWith("u-new");
    expect(facade.phCapture).toHaveBeenCalledWith("signup_completed");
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
    expect(facade.phCapture).toHaveBeenCalledWith("login");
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
    expect(facade.phCapture).not.toHaveBeenCalledWith("signup_completed");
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

  it("sign-out records a logout, resets the anonymous identity, and unmount unsubscribes", async () => {
    const { unmount } = render(<PostHogProvider />);
    await flush();
    act(() => authCb?.("SIGNED_OUT", null));
    expect(facade.phCapture).toHaveBeenCalledWith("logout");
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
