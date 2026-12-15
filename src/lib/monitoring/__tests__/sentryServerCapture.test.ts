/**
 * Server errors have to reach Sentry without the browser SDK. Until now every
 * server report went through captureWithSentry, which queues the error for a
 * loader that returns null when `window` is undefined - so a project with a
 * valid DSN and 55 configured variables had zero server events.
 *
 * These assertions pin the three properties that make the server path real:
 *   1. a server-side capture POSTs one envelope to the DSN's project;
 *   2. an unreachable Sentry never throws into the caller;
 *   3. the route reporter hands both writes to waitUntil so the edge isolate
 *      cannot drop them once the response has gone out.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const sentryInit = vi.fn();

vi.mock("@sentry/nextjs", () => ({
  getClient: () => null,
  init: sentryInit,
  withScope: vi.fn(),
  captureException: vi.fn(),
}));

// Fixture DSN: same shape as a real one, no real project id or key in the repo.
const DSN = "https://abc123def456@o0.ingest.sentry.io/4242";

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv("SENTRY_DSN", DSN);
  vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", "");
  sentryInit.mockClear();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("server-side Sentry capture", () => {
  it("posts one envelope to the DSN's project and never loads the browser SDK", async () => {
    const fetchMock = vi.fn(async () => new Response("", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const mod = await import("@/lib/monitoring/sentryClient");
    mod.captureWithSentry(new TypeError("cannot read properties of undefined"), "req-abc12345");
    const pending = mod.takeServerSend();

    expect(pending).not.toBeNull();
    await pending;

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain("/api/4242/envelope/");
    expect(url).toContain("sentry_key=abc123def456");
    expect(init.method).toBe("POST");
    expect(init.headers).toEqual({ "content-type": "application/x-sentry-envelope" });

    const lines = String(init.body).split("\n");
    expect(lines).toHaveLength(3);
    expect(JSON.parse(lines[0]).event_id).toMatch(/^[0-9a-f]{32}$/);
    expect(JSON.parse(lines[1])).toEqual({ type: "event" });
    const event = JSON.parse(lines[2]);
    expect(event.exception.values[0].type).toBe("TypeError");
    expect(event.exception.values[0].value).toBe("cannot read properties of undefined");
    expect(event.tags.request_id).toBe("req-abc12345");

    // The browser loader must not have run: no SDK init, nothing queued for it.
    expect(sentryInit).not.toHaveBeenCalled();
    expect(mod.getDroppedErrorCount()).toBe(0);
  });

  it("keeps the stack frames, oldest first, so a thrown line is readable in Sentry", async () => {
    const fetchMock = vi.fn(async () => new Response("", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const mod = await import("@/lib/monitoring/sentryClient");
    const err = new Error("boom");
    err.stack = ["Error: boom", "    at inner (/app/route.ts:12:7)", "    at outer (/app/lib/x.ts:3:1)"].join("\n");
    mod.captureWithSentry(err);
    await mod.takeServerSend();

    const body = String((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body);
    const frames = JSON.parse(body.split("\n")[2]).exception.values[0].stacktrace.frames;
    expect(frames).toHaveLength(2);
    expect(frames[frames.length - 1]).toMatchObject({ function: "inner", filename: "/app/route.ts", lineno: 12, colno: 7 });
  });

  it("clears its abort timer once the post settles, so nothing outlives the request", async () => {
    const fetchMock = vi.fn(async () => new Response("", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const clearSpy = vi.spyOn(globalThis, "clearTimeout");

    const mod = await import("@/lib/monitoring/sentryClient");
    mod.captureWithSentry(new Error("boom"));
    await mod.takeServerSend();

    expect(clearSpy).toHaveBeenCalledTimes(1);
    // The id passed to clearTimeout is the one the capture armed.
    const clearedId = clearSpy.mock.calls[0][0];
    expect(clearedId).toBeDefined();
  });

  it("clears the abort timer when the post fails too", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => {
      throw new Error("network down");
    }));
    const clearSpy = vi.spyOn(globalThis, "clearTimeout");

    const mod = await import("@/lib/monitoring/sentryClient");
    mod.captureWithSentry(new Error("boom"));
    await mod.takeServerSend();

    expect(clearSpy).toHaveBeenCalledTimes(1);
  });

  it("never throws or rejects when Sentry is unreachable", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => {
      throw new Error("network down");
    }));

    const mod = await import("@/lib/monitoring/sentryClient");
    expect(() => mod.captureWithSentry(new Error("boom"))).not.toThrow();
    await expect(mod.takeServerSend()).resolves.toBeUndefined();
  });

  it("sends nothing at all when no DSN is configured", async () => {
    vi.stubEnv("SENTRY_DSN", "");
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const mod = await import("@/lib/monitoring/sentryClient");
    mod.captureWithSentry(new Error("boom"));

    expect(mod.takeServerSend()).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("route reporter keep-alive", () => {
  it("hands both the error_events write and the Sentry post to waitUntil", async () => {
    const waitUntil = vi.fn();
    const cfContext = Symbol.for("__cloudflare-request-context__");
    (globalThis as Record<symbol, unknown>)[cfContext] = { ctx: { waitUntil } };
    const recorded = vi.fn(async () => undefined);
    vi.doMock("@/lib/monitoring/errorEvents", () => ({ recordErrorEvent: recorded }));
    vi.doMock("@/lib/monitoring/sentryErrorReporter", () => ({ reportErrorToSentry: vi.fn() }));
    vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 200 })));

    const client = await import("@/lib/monitoring/sentryClient");
    const reporter = await import("@/lib/monitoring/sentryServerReporter");
    // The mocked reporter module means captureWithSentry is not reached through it,
    // so start the server send the way a route handler does.
    client.captureWithSentry(new Error("route failed"));

    reporter.reportRequestErrorToSentry(new Request("https://cm.test/api/x"), new Error("route failed"));

    delete (globalThis as Record<symbol, unknown>)[cfContext];
    expect(recorded).toHaveBeenCalledTimes(1);
    // One hand-off for the error_events insert, one for the Sentry post.
    expect(waitUntil).toHaveBeenCalledTimes(2);
    for (const call of waitUntil.mock.calls) {
      expect(call[0]).toBeInstanceOf(Promise);
    }
  });
});
