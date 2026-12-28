// @vitest-environment jsdom
/**
 * The client asked for a trace sample rate and never asked for browser tracing, and the SDK's defaults do not include it,
 * so no pageload or navigation transaction was ever created (28 Dec 2026). This cell pins the integration into the init
 * options, because the failure mode is silent: a config that samples nothing is indistinguishable from a working one.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const browserTracing = vi.hoisted(() => ({ marker: { name: "BrowserTracing" } }));
const init = vi.hoisted(() => vi.fn());

vi.mock("@sentry/nextjs", () => ({
  getClient: () => null,
  init,
  browserTracingIntegration: () => browserTracing.marker,
}));

vi.mock("@/lib/analytics/cookieConsent", () => ({ readCookieConsent: () => true }));

const settle = async () => {
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
};

beforeEach(() => {
  init.mockClear();
  vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", "https://key@o1.ingest.sentry.io/1");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("the client SDK asks for browser tracing", () => {
  it("adds the browser tracing integration to the defaults", async () => {
    const { loadSentryClient } = await import("../sentryClient");
    await loadSentryClient();
    await settle();
    expect(init).toHaveBeenCalled();
    const options = init.mock.calls[0][0] as any;
    expect(typeof options.integrations).toBe("function");
    const defaults = [{ name: "Default" }];
    const merged = options.integrations(defaults);
    expect(merged).toContain(browserTracing.marker);
    expect(merged).toContain(defaults[0]);
  });
});
