// @vitest-environment jsdom
// Owner, 17 Dec: the marker must reach PostHog both as a person property (the project's internal/test cohort acts on
// that) and as an event property (so a read that never identifies still sees it). A session without the marker must
// send exactly what it sent before.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { COOKIE_CONSENT_KEY } from "@/components/CookieNotice";

const posthogMock = {
  init: vi.fn(),
  capture: vi.fn(),
  identify: vi.fn(),
  reset: vi.fn(),
  register: vi.fn(),
  setPersonProperties: vi.fn(),
};
vi.mock("posthog-js/dist/module.slim", () => ({ default: posthogMock }));
vi.mock("posthog-js/dist/extension-bundles", () => ({
  AnalyticsExtensions: {
    autocapture: class FakeAutocapture {},
    historyAutocapture: class FakeHistory {},
  },
  SessionReplayExtensions: { sessionRecording: class FakeSessionRecording {} },
}));

const KEY = "phc_test_key";
const consent = (on: boolean) =>
  window.localStorage.setItem(COOKIE_CONSENT_KEY, JSON.stringify({ v: 1, data: on }));

beforeEach(() => {
  window.localStorage.clear();
  vi.resetModules();
  Object.values(posthogMock).forEach((f) => f.mockReset());
  process.env.NEXT_PUBLIC_POSTHOG_KEY = KEY;
  process.env.NEXT_PUBLIC_POSTHOG_HOST = "https://us.i.posthog.com";
  (window as any).requestIdleCallback = (cb: () => void) => cb();
  document.cookie = "cm_internal=; path=/; max-age=0";
});
afterEach(() => {
  delete process.env.NEXT_PUBLIC_POSTHOG_KEY;
  delete process.env.NEXT_PUBLIC_POSTHOG_HOST;
  delete (window as any).requestIdleCallback;
  document.cookie = "cm_internal=; path=/; max-age=0";
  vi.resetModules();
});

async function freshFacade() {
  return await import("../posthog");
}

describe("the internal-session marker in the PostHog facade", () => {
  it("flags a marked session as a person property at init", async () => {
    consent(true);
    document.cookie = "cm_internal=1; path=/";
    const ph = await freshFacade();
    await ph.initPostHog();
    expect(posthogMock.setPersonProperties).toHaveBeenCalledWith({ $internal_or_test_user: true });
  });

  it("puts the marker on the event too, so an unidentified read still sees it", async () => {
    consent(true);
    document.cookie = "cm_internal=1; path=/";
    const ph = await freshFacade();
    await ph.initPostHog();
    ph.phCapture("feed_impression", { card_count: 3 });
    expect(posthogMock.capture).toHaveBeenCalledWith("feed_impression", {
      card_count: 3,
      $internal_or_test_user: true,
    });
  });

  it("sends an unmarked session exactly what it sent before", async () => {
    consent(true);
    const ph = await freshFacade();
    await ph.initPostHog();
    expect(posthogMock.setPersonProperties).not.toHaveBeenCalled();
    ph.phCapture("feed_impression", { card_count: 3 });
    expect(posthogMock.capture).toHaveBeenCalledWith("feed_impression", { card_count: 3 });
  });

  it("marks nothing without consent", async () => {
    consent(false);
    document.cookie = "cm_internal=1; path=/";
    const ph = await freshFacade();
    expect(await ph.initPostHog()).toBeNull();
    ph.phCapture("login");
    expect(posthogMock.setPersonProperties).not.toHaveBeenCalled();
    expect(posthogMock.capture).not.toHaveBeenCalled();
  });
});
