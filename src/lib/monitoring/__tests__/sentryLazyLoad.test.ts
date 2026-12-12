import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  bufferedSentryErrorCount,
  ensureSentryClient,
  getSentryClient,
  registerSentryClient,
  setSentryLoaderForTesting,
} from "@/lib/monitoring/sentryClient";
import { reportErrorToSentry } from "@/lib/monitoring/sentryErrorReporter";

const repoRoot = join(__dirname, "../../../..");

describe("Sentry stays off the critical path", () => {
  it("the client config does not import the SDK at module scope", () => {
    const source = readFileSync(join(repoRoot, "sentry.client.config.ts"), "utf8");
    expect(source).not.toMatch(/^\s*import\s+.*from\s+["']@sentry\/nextjs["']/m);
    expect(source).not.toMatch(/Sentry\.init\(/);
  });

  it("the error reporter does not import the SDK at module scope", () => {
    const source = readFileSync(
      join(repoRoot, "src/lib/monitoring/sentryErrorReporter.ts"),
      "utf8"
    );
    expect(source).not.toMatch(/^\s*import\s+.*from\s+["']@sentry\/nextjs["']/m);
  });
});

describe("errors raised before the SDK is up are kept, then flushed", () => {
  beforeEach(() => {
    (globalThis as any).__mockSentry = undefined;
    // Consent + DSN are what gate the reporter, so give it a DSN and no window (node env skips consent).
    vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", "https://public@example.test/1");
    registerSentryClient(null);
    setSentryLoaderForTesting(async () => null);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    registerSentryClient(null);
    setSentryLoaderForTesting(null);
    (globalThis as any).__mockSentry = undefined;
  });

  it("buffers while the SDK is absent, and flushes into it when it registers", async () => {
    expect(getSentryClient()).toBeNull();
    reportErrorToSentry(new Error("before the sdk"));
    await Promise.resolve();
    expect(bufferedSentryErrorCount()).toBe(1);

    const captureException = vi.fn();
    registerSentryClient({ captureException });
    expect(captureException).toHaveBeenCalledTimes(1);
    expect(bufferedSentryErrorCount()).toBe(0);
  });

  it("tags the request id through withScope when the client has one", () => {
    const captureException = vi.fn();
    const setTag = vi.fn();
    registerSentryClient({ captureException, withScope: (cb: any) => cb({ setTag }) });

    reportErrorToSentry(new Error("tagged"), { requestId: "abc12345xyz" });
    expect(setTag).toHaveBeenCalledWith("request_id", "abc12345xyz");
    expect(captureException).toHaveBeenCalledTimes(1);
  });

  it("still honours the test mock seam", () => {
    const captureException = vi.fn();
    (globalThis as any).__mockSentry = { captureException };
    reportErrorToSentry(new Error("mocked"));
    expect(captureException).toHaveBeenCalledTimes(1);
    (globalThis as any).__mockSentry = undefined;
  });

  it("loads the SDK at most once when several errors arrive together", async () => {
    setSentryLoaderForTesting(null);
    const loader = vi.fn(async () => ({ captureException: vi.fn() }));
    setSentryLoaderForTesting(loader);
    await Promise.all([ensureSentryClient(), ensureSentryClient(), ensureSentryClient()]);
    expect(loader).toHaveBeenCalledTimes(1);
  });
});
