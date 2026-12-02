// @vitest-environment jsdom
// PostHog facade: env-driven, strictly consent-gated, fail-open, id-only identify.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { COOKIE_CONSENT_KEY } from "@/components/CookieNotice";

const posthogMock = { init: vi.fn(), capture: vi.fn(), identify: vi.fn(), reset: vi.fn() };
vi.mock("posthog-js", () => ({ default: posthogMock }));

import { initPostHog, phCapture, phIdentify, phReset } from "../posthog";

const KEY = "phc_test_key";
const consent = (on: boolean) =>
  window.localStorage.setItem(COOKIE_CONSENT_KEY, JSON.stringify({ v: 1, data: on }));

beforeEach(() => {
  window.localStorage.clear();
  vi.resetModules();
  Object.values(posthogMock).forEach((f) => f.mockReset());
  process.env.NEXT_PUBLIC_POSTHOG_KEY = KEY;
  process.env.NEXT_PUBLIC_POSTHOG_HOST = "https://us.i.posthog.com";
});
afterEach(async () => {
  delete process.env.NEXT_PUBLIC_POSTHOG_KEY;
  delete process.env.NEXT_PUBLIC_POSTHOG_HOST;
  // Reset the module singleton between tests.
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

  it("consent + key: init once with autocapture and manual pageviews; capture/identify pass through", async () => {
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
    expect(await ph.initPostHog()).toBe(first);
    expect(posthogMock.init).toHaveBeenCalledTimes(1);
    ph.phCapture("job_viewed", { jobId: "j1" });
    expect(posthogMock.capture).toHaveBeenCalledWith("job_viewed", { jobId: "j1" });
    ph.phIdentify("user-uuid-1");
    expect(posthogMock.identify).toHaveBeenCalledWith("user-uuid-1");
    ph.phReset();
    expect(posthogMock.reset).toHaveBeenCalledTimes(1);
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
    const args = posthogMock.identify.mock.calls[0];
    expect(args).toEqual(["user-uuid-2"]);
  });

  it("a failing library load stays fail-open and later init can retry", async () => {
    consent(true);
    posthogMock.init.mockImplementationOnce(() => {
      throw new Error("boom");
    });
    const ph = await freshFacade();
    // init throwing synchronously is contained
    expect(await ph.initPostHog()).toBeNull();
    expect(await ph.initPostHog()).not.toBeNull();
  });
});
