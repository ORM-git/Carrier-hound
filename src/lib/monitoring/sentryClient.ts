/**
 * One lazy door to the Sentry browser SDK.
 *
 * Until 12 Dec the SDK was initialised at module scope in `sentry.client.config.ts`, which put the
 * whole browser SDK into the chunk every page loads before it can even ask for jobs. Measured on the
 * live build: the vendor chunk carrying it was 340 KB raw / 102 KiB transferred and 3.9 s of scripting
 * on a throttled phone, and the feed request did not start until 5.8 s.
 *
 * Nothing on first paint needs error capture, so the SDK now loads once the page is interactive.
 * Errors raised before it is up are buffered here and flushed the moment it registers, so the window
 * is covered rather than lost.
 */

export interface SentryClientLike {
  captureException?: (error: unknown, context?: any) => void;
  withScope?: (cb: (scope: any) => void) => void;
  init?: (options: Record<string, unknown>) => void;
  getClient?: () => unknown;
}

interface BufferedError {
  error: unknown;
  requestId?: string;
}

const MAX_BUFFERED = 25;

let client: SentryClientLike | null = null;
let loading: Promise<SentryClientLike | null> | null = null;
let buffered: BufferedError[] = [];
let loadOverride: (() => Promise<SentryClientLike | null>) | null = null;

export function getSentryClient(): SentryClientLike | null {
  return client;
}

/** The initialisation options, kept identical to the ones the eager config used. */
export function buildSentryOptions(): Record<string, unknown> {
  const dsn = process.env.NEXT_PUBLIC_SENTRY_DSN || process.env.SENTRY_DSN;
  return {
    dsn,
    // Off when DSN is absent
    enabled: !!dsn,
    tracesSampleRate: process.env.NODE_ENV === "production" ? 0.05 : 1.0,
    beforeSend(event: any) {
      if (event?.user) {
        delete event.user.ip_address;
        delete event.user.email;
        delete event.user.username;
        delete event.user.id;
      }
      if (event?.request?.headers) {
        delete event.request.headers["authorization"];
        delete event.request.headers["cookie"];
        delete event.request.headers["x-forwarded-for"];
        delete event.request.headers["cf-connecting-ip"];
      }
      if (Array.isArray(event?.breadcrumbs)) {
        event.breadcrumbs = event.breadcrumbs.map((b: any) => {
          if (b?.data && typeof b.data === "object") {
            for (const key of Object.keys(b.data)) {
              if (/token|key|secret|password|auth|jwt/i.test(key)) {
                b.data[key] = "[REDACTED]";
              }
            }
          }
          return b;
        });
      }
      return event;
    },
  };
}

/** Dispatches one error to a live client, honouring the request-id tag. */
export function captureSentryError(
  target: SentryClientLike,
  error: unknown,
  requestId?: string
): void {
  if (typeof target?.captureException !== "function") return;
  if (requestId && typeof target?.withScope === "function") {
    target.withScope((scope: any) => {
      scope.setTag("request_id", requestId);
      target.captureException!(error);
    });
    return;
  }
  target.captureException(error);
}

/**
 * Installs the live client. Anything buffered while the SDK was loading is flushed here, in order,
 * so an error raised during the first paint still reaches Sentry.
 */
export function registerSentryClient(next: SentryClientLike | null): void {
  client = next;
  if (!next || buffered.length === 0) return;
  const queued = buffered.splice(0, buffered.length);
  for (const item of queued) captureSentryError(next, item.error, item.requestId);
}

/** Keeps an error until the SDK is up. Bounded so a broken page cannot grow it without limit. */
export function bufferSentryError(error: unknown, requestId?: string): void {
  if (buffered.length >= MAX_BUFFERED) buffered.shift();
  buffered.push({ error, requestId });
}

/** For tests only: how many errors are waiting for the SDK. */
export function bufferedSentryErrorCount(): number {
  return buffered.length;
}

/** For tests only: replaces the dynamic import, so a unit test never loads the real SDK. */
export function setSentryLoaderForTesting(
  loader: (() => Promise<SentryClientLike | null>) | null
): void {
  if (process.env.NODE_ENV !== "test") {
    throw new Error("setSentryLoaderForTesting is restricted to explicit test environments");
  }
  loadOverride = loader;
  loading = null;
}

/**
 * Loads the SDK once and initialises it, unless something (the server config, or an earlier call)
 * already initialised it. Never throws: monitoring must not break a page.
 */
export function ensureSentryClient(): Promise<SentryClientLike | null> {
  if (client) return Promise.resolve(client);
  if (loading) return loading;

  const load =
    loadOverride ??
    (async () => {
      const mod: any = await import("@sentry/nextjs");
      const alreadyInitialised = typeof mod?.getClient === "function" ? mod.getClient() : null;
      if (!alreadyInitialised && typeof mod?.init === "function") {
        mod.init(buildSentryOptions());
      }
      return mod as SentryClientLike;
    });

  loading = Promise.resolve()
    .then(load)
    .then((mod) => {
      if (mod) registerSentryClient(mod);
      return client;
    })
    .catch(() => null)
    .finally(() => {
      loading = null;
    });

  return loading;
}

/**
 * Browser entry point: load the SDK after the page is interactive, never before. Scheduled from
 * `sentry.client.config.ts`, which is what the Sentry build plugin injects into the client bundle.
 */
export function scheduleSentryInit(): void {
  if (typeof window === "undefined") return;
  const start = () => {
    const idle = (window as any).requestIdleCallback;
    if (typeof idle === "function") {
      idle(() => void ensureSentryClient(), { timeout: 3000 });
    } else {
      // No timer: the load is a dynamic import, so starting it here does not block the load event, and a
      // one-shot timer nobody can cancel is exactly what the lifecycle guard is right to flag.
      void ensureSentryClient();
    }
  };
  if (document.readyState === "complete") {
    start();
  } else {
    window.addEventListener("load", start, { once: true });
  }
}
