// @vitest-environment jsdom
/**
 * Behavioural proof for the deferred Sentry load: the request id still reaches
 * Sentry through withScope, and reportRequestErrorToSentry still reads the
 * middleware's x-request-id header. These assertions exist because the
 * source-grep guard in scripts/test-request-tracing-policy.ts can only see
 * literals, and the deferred path moved them behind an async import.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const setTag = vi.fn();
const captureException = vi.fn();
const withScope = vi.fn((cb: (scope: { setTag: typeof setTag }) => void) => cb({ setTag }));
const init = vi.fn();

vi.mock("@sentry/nextjs", () => ({
  getClient: () => ({ mocked: true }),
  init,
  withScope,
  captureException,
}));

vi.mock("@/lib/analytics/cookieConsent", () => ({
  readCookieConsent: () => true,
}));

const settle = async () => {
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
};

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", "https://key@o1.ingest.sentry.io/1");
  setTag.mockClear();
  captureException.mockClear();
  withScope.mockClear();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("deferred Sentry client", () => {
  it("tags the Sentry scope with the request id once the SDK has loaded", async () => {
    const { captureWithSentry } = await import("@/lib/monitoring/sentryClient");
    captureWithSentry(new Error("boom"), "req-12345678");
    await settle();

    expect(withScope).toHaveBeenCalled();
    expect(setTag).toHaveBeenCalledWith("request_id", "req-12345678");
    expect(captureException).toHaveBeenCalled();
  });

  it("reports without a request id when none is supplied", async () => {
    const { captureWithSentry } = await import("@/lib/monitoring/sentryClient");
    captureWithSentry(new Error("plain"));
    await settle();

    expect(captureException).toHaveBeenCalled();
    expect(setTag).not.toHaveBeenCalled();
  });

  it("reportRequestErrorToSentry reads the x-request-id header and tags it", async () => {
    const { reportRequestErrorToSentry } = await import("@/lib/monitoring/sentryServerReporter");
    const request = new Request("https://careermonke.com/api/jobs/search", {
      headers: { "x-request-id": "req-abcdefgh" },
    });
    reportRequestErrorToSentry(request, new Error("route boom"));
    await settle();

    expect(setTag).toHaveBeenCalledWith("request_id", "req-abcdefgh");
  });

  it("ignores a malformed request id rather than tagging it", async () => {
    const { reportRequestErrorToSentry } = await import("@/lib/monitoring/sentryServerReporter");
    const request = new Request("https://careermonke.com/api/jobs/search", {
      headers: { "x-request-id": "bad id with spaces" },
    });
    reportRequestErrorToSentry(request, new Error("route boom"));
    await settle();

    expect(setTag).not.toHaveBeenCalled();
    expect(captureException).toHaveBeenCalled();
  });
});
