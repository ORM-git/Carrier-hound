// @vitest-environment jsdom
/**
 * Pins the pairing, not just the presence, of the deferred Sentry load's timer.
 *
 * The lifecycle scanner is allowlisted for this file, so its silence proves
 * nothing here: these tests fail if the canceller stops being wired, which is
 * exactly the regression an allowlist can hide.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const init = vi.fn();

vi.mock("@sentry/nextjs", () => ({
  getClient: () => null,
  init,
  withScope: vi.fn(),
  captureException: vi.fn(),
}));

vi.mock("@/lib/analytics/cookieConsent", () => ({
  readCookieConsent: () => true,
}));

async function freshScheduler() {
  vi.resetModules();
  return await import("@/lib/monitoring/sentryClient");
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", "https://key@o1.ingest.sentry.io/1");
  init.mockClear();
  delete (window as unknown as Record<string, unknown>).requestIdleCallback;
  delete (window as unknown as Record<string, unknown>).cancelIdleCallback;
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  delete (window as unknown as Record<string, unknown>).requestIdleCallback;
  delete (window as unknown as Record<string, unknown>).cancelIdleCallback;
});

describe("deferred Sentry load timer pairing", () => {
  it("clears the armed fallback timer when an interaction wins the race", async () => {
    const setSpy = vi.spyOn(window, "setTimeout");
    const clearSpy = vi.spyOn(window, "clearTimeout");
    const { scheduleSentryClientLoad } = await freshScheduler();

    scheduleSentryClientLoad();
    const armed = setSpy.mock.results[0]?.value;
    expect(armed).toBeDefined();

    window.dispatchEvent(new Event("pointerdown"));

    expect(clearSpy).toHaveBeenCalledWith(armed);
  });

  it("cancels the armed idle callback when an interaction wins the race", async () => {
    const cancelIdle = vi.fn();
    let armedCallback: (() => void) | null = null;
    (window as unknown as Record<string, unknown>).requestIdleCallback = (cb: () => void) => {
      armedCallback = cb;
      return 7;
    };
    (window as unknown as Record<string, unknown>).cancelIdleCallback = cancelIdle;

    const { scheduleSentryClientLoad } = await freshScheduler();
    scheduleSentryClientLoad();
    expect(armedCallback).toBeTypeOf("function");

    window.dispatchEvent(new Event("pointerdown"));

    expect(cancelIdle).toHaveBeenCalledWith(7);
  });

  it("loads the SDK when the fallback timer is allowed to fire", async () => {
    const { scheduleSentryClientLoad } = await freshScheduler();
    scheduleSentryClientLoad();

    await vi.runAllTimersAsync();

    expect(init).toHaveBeenCalled();
  });

  it("loads the SDK once even if both an interaction and the timer fire", async () => {
    const { scheduleSentryClientLoad } = await freshScheduler();
    scheduleSentryClientLoad();

    window.dispatchEvent(new Event("keydown"));
    await vi.runAllTimersAsync();
    window.dispatchEvent(new Event("scroll"));
    await vi.runAllTimersAsync();

    expect(init).toHaveBeenCalledTimes(1);
  });
});
