import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ensureServerSentryInit, resetServerSentryInitForTests } from "./sentryErrorReporter";

const saved = { a: process.env.SENTRY_DSN, b: process.env.NEXT_PUBLIC_SENTRY_DSN };
beforeEach(() => {
  resetServerSentryInitForTests();
  delete process.env.SENTRY_DSN;
  delete process.env.NEXT_PUBLIC_SENTRY_DSN;
});
afterEach(() => {
  if (saved.a === undefined) delete process.env.SENTRY_DSN; else process.env.SENTRY_DSN = saved.a;
  if (saved.b === undefined) delete process.env.NEXT_PUBLIC_SENTRY_DSN; else process.env.NEXT_PUBLIC_SENTRY_DSN = saved.b;
});

describe("ensureServerSentryInit", () => {
  it("does nothing without a DSN", () => {
    const init = vi.fn();
    ensureServerSentryInit({ getClient: () => undefined, init });
    expect(init).not.toHaveBeenCalled();
  });
  it("inits once with the DSN, no PII and no tracing when no client exists", () => {
    process.env.SENTRY_DSN = "https://k@o1.ingest.us.sentry.io/2";
    const init = vi.fn();
    const sdk = { getClient: () => undefined, init };
    ensureServerSentryInit(sdk);
    ensureServerSentryInit(sdk);
    expect(init).toHaveBeenCalledTimes(1);
    const o = init.mock.calls[0][0];
    expect(o.dsn).toBe("https://k@o1.ingest.us.sentry.io/2");
    expect(o.sendDefaultPii).toBe(false);
    expect(o.tracesSampleRate).toBe(0);
  });
  it("does not re-init when a client already exists", () => {
    process.env.SENTRY_DSN = "https://k@o1.ingest.us.sentry.io/2";
    const init = vi.fn();
    ensureServerSentryInit({ getClient: () => ({}), init });
    expect(init).not.toHaveBeenCalled();
  });
  it("beforeSend strips auth, cookies and user identity", () => {
    process.env.SENTRY_DSN = "https://k@o1.ingest.us.sentry.io/2";
    const init = vi.fn();
    ensureServerSentryInit({ getClient: () => undefined, init });
    const ev = init.mock.calls[0][0].beforeSend({ user: { email: "a@b.c", id: "u" }, request: { headers: { authorization: "x", cookie: "y", accept: "z" }, cookies: { s: 1 } } });
    expect(ev.user).toEqual({});
    expect(ev.request.headers).toEqual({ accept: "z" });
    expect(ev.request.cookies).toBeUndefined();
  });
  it("beforeSend drops the query string and fragment from request.url", () => {
    process.env.SENTRY_DSN = "https://k@o1.ingest.us.sentry.io/2";
    const init = vi.fn();
    ensureServerSentryInit({ getClient: () => undefined, init });
    const ev = init.mock.calls[0][0].beforeSend({ request: { url: "https://careermonke.com/api/x?token=abc&email=a%40b.c#frag", query_string: "token=abc" } });
    expect(ev.request.url).toBe("https://careermonke.com/api/x");
    expect(ev.request.query_string).toBeUndefined();
  });
  it("never throws when init throws", () => {
    process.env.SENTRY_DSN = "https://k@o1.ingest.us.sentry.io/2";
    expect(() => ensureServerSentryInit({ getClient: () => undefined, init: () => { throw new Error("boom"); } })).not.toThrow();
  });
});
