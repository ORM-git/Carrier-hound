// @vitest-environment jsdom
// PostHog facade: env-driven, strictly consent-gated, fail-open, id-only identify, never in the
// critical path (slim build via dynamic import, init only after window load + idle).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { COOKIE_CONSENT_KEY } from "@/components/CookieNotice";

const posthogMock = { init: vi.fn(), capture: vi.fn(), identify: vi.fn(), reset: vi.fn() };
vi.mock("posthog-js/dist/module.slim", () => ({ default: posthogMock }));
vi.mock("posthog-js/dist/extension-bundles", () => ({
  AnalyticsExtensions: { autocapture: class FakeAutocapture {}, historyAutocapture: class FakeHistory {} },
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
  // jsdom has no requestIdleCallback; run idle work synchronously in tests.
  (window as any).requestIdleCallback = (cb: () => void) => cb();
});
afterEach(() => {
  delete process.env.NEXT_PUBLIC_POSTHOG_KEY;
  delete process.env.NEXT_PUBLIC_POSTHOG_HOST;
  delete (window as any).requestIdleCallback;
  vi.resetModules();
});

async function freshFacade() {
  return (await import("../posthog"))!;
}

describe("posthog facade", () => {
  it("no env key: init is a no-op and the library is never touched", async () => {
    delete process.env.NEXT_PUBLIC_POSTHOG_KEY;
    consent(true);
    const ph = await freshFacade();
    expect(await ph.initPostHog()).toBeNull();
    ph.phCapture("login");
    expect(posthogMock.init).not.toHaveBeenCalled();
    expect(posthogMock.capture).not.toHaveBeenCalled();
  });

  it("no consent: nothing initializes or captures", async () => {
    const ph = await freshFacade();
    expect(await ph.initPostHog()).toBeNull();
    ph.phCapture("login");
    ph.phIdentify("u1");
    expect(posthogMock.init).not.toHaveBeenCalled();
    expect(posthogMock.capture).not.toHaveBeenCalled();
    expect(posthogMock.identify).not.toHaveBeenCalled();
  });

  it("consent + key: init once with the slim build, autocapture extension and manual pageviews", async () => {
    consent(true);
    const ph = await freshFacade();
    const first = await ph.initPostHog();
    expect(first).not.toBeNull();
    expect(posthogMock.init).toHaveBeenCalledTimes(1);
    const [key, config] = posthogMock.init.mock.calls[0];
    expect(key).toBe(KEY);
    expect(config.api_host).toBe("https://us.i.posthog.com");
    expect(config.autocapture).toBe(true);
    expect(config.capture_pageview).toBe(false);
    expect(config.__extensionClasses.autocapture).toBeDefined();
    expect(config.__extensionClasses.historyAutocapture).toBeUndefined();
    // The slim build creates the recorder only when the extension class is passed explicitly.
    expect(config.__extensionClasses.sessionRecording).toBeDefined();
    // Session replay: enabled but consent-gated by init timing, console logs off, maximum masking.
    expect(config.disable_session_recording).toBe(false);
    expect(config.enable_recording_console_log).toBe(false);
    expect(config.session_recording.maskAllInputs).toBe(true);
    expect(config.session_recording.maskTextSelector).toBe("*");
    expect(config.session_recording.blockSelector).toContain('input[type="password"]');
    expect(await ph.initPostHog()).toBe(first);
    expect(posthogMock.init).toHaveBeenCalledTimes(1);
    ph.phCapture("job_viewed", { jobId: "j1" });
    expect(posthogMock.capture).toHaveBeenCalledWith("job_viewed", { jobId: "j1" });
    ph.phIdentify("user-uuid-1");
    expect(posthogMock.identify).toHaveBeenCalledWith("user-uuid-1");
    ph.phReset();
    expect(posthogMock.reset).toHaveBeenCalledTimes(1);
  });

  it("init waits for idle time: no library work happens synchronously at call time", async () => {
    consent(true);
    let idle: (() => void) | null = null;
    (window as any).requestIdleCallback = (cb: () => void) => {
      idle = cb;
    };
    const ph = await freshFacade();
    const pending = ph.initPostHog();
    expect(posthogMock.init).not.toHaveBeenCalled();
    idle!();
    expect(await pending).not.toBeNull();
    expect(posthogMock.init).toHaveBeenCalledTimes(1);
  });

  it("events and identify before init completes are queued and flushed after", async () => {
    consent(true);
    let idle: (() => void) | null = null;
    (window as any).requestIdleCallback = (cb: () => void) => {
      idle = cb;
    };
    const ph = await freshFacade();
    const pending = ph.initPostHog();
    ph.phIdentify("u-early");
    ph.phCapture("filter_changed", { path: "/jobs" });
    expect(posthogMock.capture).not.toHaveBeenCalled();
    idle!();
    await pending;
    expect(posthogMock.identify).toHaveBeenCalledWith("u-early");
    expect(posthogMock.capture).toHaveBeenCalledWith("filter_changed", { path: "/jobs" });
  });

  it("consent revoked after init: capture and identify stop, reset still allowed", async () => {
    consent(true);
    const ph = await freshFacade();
    await ph.initPostHog();
    consent(false);
    ph.phCapture("login");
    ph.phIdentify("u1");
    expect(posthogMock.capture).not.toHaveBeenCalled();
    expect(posthogMock.identify).not.toHaveBeenCalled();
    ph.phReset();
    expect(posthogMock.reset).toHaveBeenCalledTimes(1);
  });

  it("identify carries only the user id, never PII", async () => {
    consent(true);
    const ph = await freshFacade();
    await ph.initPostHog();
    ph.phIdentify("user-uuid-2");
    expect(posthogMock.identify.mock.calls[0]).toEqual(["user-uuid-2"]);
  });

  it("a failing library load stays fail-open and later init can retry", async () => {
    consent(true);
    posthogMock.init.mockImplementationOnce(() => {
      throw new Error("boom");
    });
    const ph = await freshFacade();
    expect(await ph.initPostHog()).toBeNull();
    expect(await ph.initPostHog()).not.toBeNull();
  });
});
