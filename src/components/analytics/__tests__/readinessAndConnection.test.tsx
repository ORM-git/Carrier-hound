// @vitest-environment jsdom
// Owner, 18 Dec 2026: the funnel could see a pageview and then nothing, which is the same row whether the page never
// rendered or the visitor bounced. app_ready makes "no readiness event" mean "this page never became interactive", and
// the pageview now carries the connection type so a slow network can be told from a slow page.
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
  nav: { pathname: "/", search: "" },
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
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: vi.fn() } } }),
      getSession: async () => ({ data: { session: null } }),
    },
  }),
}));

import PostHogProvider, { effectiveConnectionType } from "../PostHogProvider";

const flush = () => act(async () => {});

const captures = (event: string) => facade.phCapture.mock.calls.filter((c) => c[0] === event);

beforeEach(() => {
  mocks.nav.pathname = "/";
  Object.values(facade).forEach((f) => f.mockReset());
  facade.afterLoadAndIdle.mockResolvedValue(undefined);
  facade.analyticsAllowed.mockReturnValue(true);
  facade.initPostHog.mockResolvedValue({ fake: "client" });
  facade.internalTrafficProperties.mockResolvedValue({});
  facade.internalSessionIsInternal.mockResolvedValue(false);
  delete (navigator as any).connection;
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
});

describe("readiness", () => {
  it("sends app_ready once for the route the reader ended up on, after the page is interactive", async () => {
    render(<PostHogProvider />);
    await flush();
    // Two frames after ready, as the effect schedules it.
    await act(async () => { await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(null)))); });
    const ready = captures("app_ready");
    expect(ready).toHaveLength(1);
    expect(ready[0][1]).toEqual({ route: "/" });
  });

  it("is one app_ready per page load, not one per route change", async () => {
    // A route change after the frames have landed is a pageview, not a new load: app_ready must not fire again, or the
    // count stops meaning "loads that became interactive" and starts meaning "navigations".
    const { rerender } = render(<PostHogProvider />);
    await flush();
    await act(async () => { await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(null)))); });
    expect(captures("app_ready")).toHaveLength(1);

    mocks.nav.pathname = "/jobs";
    rerender(<PostHogProvider />);
    await flush();
    await act(async () => { await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(null)))); });
    expect(captures("app_ready")).toHaveLength(1);
    expect(captures("app_ready")[0][1]).toEqual({ route: "/" });
  });

  it("an interrupted load sends nothing for itself, and the app_ready that survives names the DESTINATION route", async () => {
    // The failure this pins: the ref used to be set before the frames landed, so a route change inside that window
    // cancelled the frames and left the flag set - the load then looked like a page that never became interactive.
    // Moving the set back ahead of the frames fails exactly this case.
    const { rerender } = render(<PostHogProvider />);
    await flush();
    // Change route inside the two-frame window, before the frames run.
    mocks.nav.pathname = "/jobs";
    rerender(<PostHogProvider />);
    await flush();
    await act(async () => { await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(null)))); });
    const ready = captures("app_ready");
    expect(ready).toHaveLength(1);
    // The abandoned "/" load sent nothing; the load that actually settled sent its own route.
    expect(ready[0][1]).toEqual({ route: "/jobs" });
  });

  it("sends nothing at all when the analytics client never becomes ready - the claim the event exists for", async () => {
    // The vacuous case this replaces mocked afterLoadAndIdle, which does not gate `ready`; the frames simply never ran.
    // This one holds initPostHog itself open, so `ready` stays false while the frames do run: with the !ready guard
    // removed, one app_ready is captured and this fails. "No app_ready" only means "never became interactive" if this
    // case is bound.
    facade.initPostHog.mockReturnValue(new Promise(() => {}));
    render(<PostHogProvider />);
    await flush();
    await act(async () => { await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(null)))); });
    expect(captures("app_ready")).toHaveLength(0);
  });

  it("sends nothing on an internal Next.js route", async () => {
    // The skip is bound here: with it removed, an internal route would send a readiness event that no reader's page
    // load ever corresponded to.
    mocks.nav.pathname = "/_next/static/chunks/app.js";
    render(<PostHogProvider />);
    await flush();
    await act(async () => { await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(null)))); });
    expect(captures("app_ready")).toHaveLength(0);
  });

  it("sends nothing before the provider is ready, so no event means no render", async () => {
    facade.afterLoadAndIdle.mockReturnValue(new Promise(() => {}));
    render(<PostHogProvider />);
    await flush();
    expect(captures("app_ready")).toHaveLength(0);
  });
});

describe("connection type on the pageview", () => {
  it("carries the effective type when the browser exposes one", async () => {
    (navigator as any).connection = { effectiveType: "3g" };
    render(<PostHogProvider />);
    await flush();
    const pv = captures("$pageview");
    expect(pv.length).toBeGreaterThan(0);
    expect(pv[0][1].connection_type).toBe("3g");
  });

  it("omits the property where the browser does not expose it, rather than sending a guess", async () => {
    render(<PostHogProvider />);
    await flush();
    const pv = captures("$pageview");
    expect(pv.length).toBeGreaterThan(0);
    expect("connection_type" in pv[0][1]).toBe(false);
    expect(effectiveConnectionType()).toBeNull();
  });
});

describe("$pathname on the pageview", () => {
  it("names the route on its own, so a path filter cannot read zero while the URL carries a query", async () => {
    // The demo carries its state in the query, so this is the shape a path-filtered funnel misses.
    window.history.replaceState(null, "", "/demo?category=ai&phase=tour");
    mocks.nav.pathname = "/demo";
    render(<PostHogProvider />);
    await flush();
    const pv = captures("$pageview");
    expect(pv.length).toBeGreaterThan(0);
    expect(pv[0][1].$current_url).toBe("http://localhost:3000/demo?category=ai&phase=tour");
    expect(pv[0][1].$pathname).toBe("/demo");
  });

  it("names the route on a query-less page too, rather than leaving the property off", async () => {
    mocks.nav.pathname = "/demo";
    render(<PostHogProvider />);
    await flush();
    const pv = captures("$pageview");
    expect(pv.length).toBeGreaterThan(0);
    expect(pv[0][1].$pathname).toBe("/demo");
  });
});
