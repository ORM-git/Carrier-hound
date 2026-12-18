// @vitest-environment jsdom
// The consent gate, proved through the real facade rather than a mock: the landing tracker must send nothing at all
// before the cookie banner's OK, and must send landing_section_viewed once it is given. phCapture is the only path
// the tracker uses; this test drives the real page and watches the library the facade would call.
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { COOKIE_CONSENT_KEY } from "@/components/CookieNotice";

const posthogMock = { init: vi.fn(), capture: vi.fn(), identify: vi.fn(), reset: vi.fn(), register: vi.fn() };
vi.mock("posthog-js/dist/module.slim", () => ({ default: posthogMock }));
vi.mock("posthog-js/dist/extension-bundles", () => ({
  AnalyticsExtensions: { autocapture: class {}, historyAutocapture: class {} },
  SessionReplayExtensions: { sessionRecording: class {} },
}));
vi.mock("@/components/landing/careermonke-landing-v2-runtime", () => ({ initCareerMonkeLandingV2: () => () => {} }));
vi.mock("@/lib/auth/session", () => ({
  getAuthUser: async () => null,
  getUserPreferences: async () => null,
  saveUserPreferences: async () => undefined,
  signOutUser: async () => undefined,
}));

type Entry = { target: Element; isIntersecting: boolean; intersectionRatio: number };
class FakeObserver {
  static instances: FakeObserver[] = [];
  targets: Element[] = [];
  constructor(
    private callback: (entries: Entry[]) => void,
    readonly options: IntersectionObserverInit
  ) {
    FakeObserver.instances.push(this);
  }
  observe(target: Element) {
    this.targets.push(target);
  }
  unobserve(target: Element) {
    this.targets = this.targets.filter((t) => t !== target);
  }
  disconnect() {
    this.targets = [];
  }
  fire(target: Element, ratio: number) {
    this.callback([{ target, isIntersecting: ratio > 0, intersectionRatio: ratio }]);
  }
}
const trackerObservers = () => FakeObserver.instances.filter((o) => o.options.threshold === 0.15);
const consent = (on: boolean) => window.localStorage.setItem(COOKIE_CONSENT_KEY, JSON.stringify({ v: 1, data: on }));

async function openLanding() {
  const { default: LandingPage } = await import("@/app/page");
  render(<LandingPage />);
  const observer = trackerObservers()[0];
  expect(observer).toBeTruthy();
  return observer;
}

beforeEach(() => {
  window.localStorage.clear();
  vi.resetModules();
  FakeObserver.instances = [];
  vi.stubGlobal("IntersectionObserver", FakeObserver);
  Object.values(posthogMock).forEach((f) => f.mockReset());
  process.env.NEXT_PUBLIC_POSTHOG_KEY = "phc_test_key";
  process.env.NEXT_PUBLIC_POSTHOG_HOST = "https://us.i.posthog.com";
  (window as any).requestIdleCallback = (cb: () => void) => cb();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  delete process.env.NEXT_PUBLIC_POSTHOG_KEY;
  delete process.env.NEXT_PUBLIC_POSTHOG_HOST;
  delete (window as any).requestIdleCallback;
  vi.resetModules();
});

describe("landing section tracking and consent", () => {
  it("sends nothing while there is no consent, and sends the next section once there is", async () => {
    const ph = await import("@/lib/analytics/posthog");
    expect(await ph.initPostHog()).toBeNull();
    const observer = await openLanding();
    const targets = [...observer.targets];
    // Eight sections reached with no consent record on the device.
    for (const target of targets.slice(0, 8)) observer.fire(target, 0.6);
    await new Promise((r) => setTimeout(r, 30));
    expect(posthogMock.init).not.toHaveBeenCalled();
    expect(posthogMock.capture).not.toHaveBeenCalled();
    // The same wiring, same page, same observer, now with the banner's OK: the ninth section arrives. Without this
    // half the silence above could just be a tracker that never fired.
    consent(true);
    observer.fire(targets[8], 0.6);
    await new Promise((r) => setTimeout(r, 30));
    expect(posthogMock.capture).toHaveBeenCalledWith("landing_section_viewed", { section: "preview", path: "/" });
    expect(posthogMock.capture).toHaveBeenCalledTimes(1);
  });

  it("sends landing_section_viewed for a section once consent is on", async () => {
    consent(true);
    const ph = await import("@/lib/analytics/posthog");
    expect(await ph.initPostHog()).not.toBeNull();
    const observer = await openLanding();
    observer.fire(observer.targets[0], 0.6);
    expect(posthogMock.capture).toHaveBeenCalledWith("landing_section_viewed", { section: "hero", path: "/" });
  });
});
