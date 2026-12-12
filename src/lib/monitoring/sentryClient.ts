/**
 * Lazy loader for the Sentry browser SDK.
 *
 * The SDK used to reach the first load by two routes: `withSentryConfig`
 * injects `sentry.client.config.ts` into the client entry, and
 * `sentryErrorReporter.ts` imported the SDK statically from components that
 * mount in the root layout. Both had to go for the SDK to leave the initial
 * bundle; this module is the single place it is now loaded from.
 *
 * Load order: after the page is idle, on the first user interaction, or on the
 * first reported error, whichever comes first. Errors reported before the
 * module lands are queued (bounded) and flushed with the same event shape the
 * eager SDK produced. Nothing is dropped silently: the drop counter is exposed
 * for the error surfaces and every drop also warns in the console.
 */
import type * as SentryNamespace from "@sentry/nextjs";

type SentryModule = typeof SentryNamespace;

/** Errors held while the SDK loads. Small on purpose: this is a buffer, not a log. */
const QUEUE_LIMIT = 25;
/** How long the page may sit idle before the SDK is fetched anyway. */
const IDLE_TIMEOUT_MS = 3_000;
/** Backstop for browsers without requestIdleCallback. */
const FALLBACK_DELAY_MS = 4_000;

interface QueuedError {
  error: unknown;
  requestId?: string;
}

const queue: QueuedError[] = [];
let loaded: SentryModule | null = null;
let loading: Promise<SentryModule | null> | null = null;
let droppedCount = 0;
let scheduled = false;

function sentryDsn(): string | undefined {
  const value = process.env.NEXT_PUBLIC_SENTRY_DSN || process.env.SENTRY_DSN;
  return value && value.trim() ? value : undefined;
}

/** Number of errors this page could not hand to Sentry. Exported for tests and error surfaces. */
export function getDroppedErrorCount(): number {
  return droppedCount;
}

function noteDrop(reason: string): void {
  droppedCount += 1;
  try {
    // Console only: this module must never throw or recurse into error reporting.
    console.warn(
      `[monitoring] error not sent to Sentry (${reason}); dropped on this page: ${droppedCount}`,
    );
  } catch {
    /* ignore */
  }
}

async function initSentryClient(): Promise<SentryModule | null> {
  if (typeof window === "undefined") return null;
  // Same DSN gate as the previous eager init: no DSN, no SDK.
  if (!sentryDsn()) return null;

  try {
    const Sentry = await import("@sentry/nextjs");
    if (!Sentry.getClient()) {
      Sentry.init({
        dsn: sentryDsn(),
        enabled: true,
        // Low traces sample rate to minimize client bundle and network impact
        tracesSampleRate: process.env.NODE_ENV === "production" ? 0.05 : 1.0,

        // Sanitize any potential PII or tokens before dispatching event
        beforeSend(event) {
          if (event.user) {
            delete event.user.ip_address;
            delete event.user.email;
            delete event.user.username;
            delete event.user.id;
          }
          if (event.request?.headers) {
            delete event.request.headers["authorization"];
            delete event.request.headers["cookie"];
            delete event.request.headers["x-forwarded-for"];
            delete event.request.headers["cf-connecting-ip"];
          }
          if (event.breadcrumbs) {
            event.breadcrumbs = event.breadcrumbs.map((b) => {
              if (b.data && typeof b.data === "object") {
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
      });
    }
    return Sentry;
  } catch {
    noteDrop("Sentry module failed to load");
    return null;
  }
}

function flushQueue(Sentry: SentryModule | null): void {
  if (!Sentry) {
    const unsent = queue.splice(0, queue.length);
    for (let i = 0; i < unsent.length; i += 1) noteDrop("Sentry unavailable at flush");
    return;
  }
  while (queue.length > 0) {
    const next = queue.shift();
    if (!next) continue;
    try {
      if (next.requestId && typeof Sentry.withScope === "function") {
        Sentry.withScope((scope) => {
          scope.setTag("request_id", next.requestId as string);
          Sentry.captureException(next.error);
        });
      } else {
        Sentry.captureException(next.error);
      }
    } catch {
      noteDrop("captureException failed");
    }
  }
}

/** Fetches and initialises the SDK once. Safe to call from anywhere, any number of times. */
export function loadSentryClient(): Promise<SentryModule | null> {
  if (typeof window === "undefined") return Promise.resolve(null);
  if (!loading) {
    loading = initSentryClient().then((Sentry) => {
      loaded = Sentry;
      flushQueue(Sentry);
      return Sentry;
    });
  }
  return loading;
}

/**
 * Sends one error to Sentry, loading the SDK first if it is not there yet.
 * Mirrors the previous synchronous `Sentry.captureException` call shape,
 * including the optional `request_id` tag.
 */
export function captureWithSentry(error: unknown, requestId?: string): void {
  if (loaded) {
    try {
      if (requestId && typeof loaded.withScope === "function") {
        loaded.withScope((scope) => {
          scope.setTag("request_id", requestId);
          loaded!.captureException(error);
        });
      } else {
        loaded.captureException(error);
      }
    } catch {
      noteDrop("captureException failed");
    }
    return;
  }

  if (queue.length >= QUEUE_LIMIT) {
    noteDrop("queue full");
    return;
  }
  queue.push({ error, requestId });
  void loadSentryClient();
}

/**
 * Called from the client entry (sentry.client.config.ts) so the SDK is fetched
 * once the page is usable rather than during the first load.
 */
/**
 * Arms a one-shot idle callback and returns the function that cancels it, so the
 * acquisition and its cleanup live in one scope.
 */
function armIdle(cb: () => void, timeoutMs: number): () => void {
  const w = window as Window & {
    requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
    cancelIdleCallback?: (id: number) => void;
  };
  const handle = w.requestIdleCallback!(cb, { timeout: timeoutMs });
  return () => {
    if (typeof w.cancelIdleCallback === "function") w.cancelIdleCallback(handle);
  };
}

/** Same for the timer fallback, used when requestIdleCallback is unavailable. */
function armTimeout(cb: () => void, ms: number): () => void {
  const handle = window.setTimeout(cb, ms);
  return () => {
    window.clearTimeout(handle);
  };
}

/**
 * Called from the client entry (sentry.client.config.ts) so the SDK is fetched
 * once the page is usable rather than during the first load.
 */
export function scheduleSentryClientLoad(): void {
  if (typeof window === "undefined" || scheduled) return;
  scheduled = true;

  // Whichever trigger fires first cancels the other, so the deferred load never
  // leaves a timer or an idle callback alive once the SDK has been requested.
  let cancelPending: () => void = () => {};

  const fire = () => {
    cancelPending();
    cancelPending = () => {};
    void loadSentryClient();
  };

  const onInteraction = () => {
    window.removeEventListener("pointerdown", onInteraction);
    window.removeEventListener("keydown", onInteraction);
    window.removeEventListener("scroll", onInteraction);
    fire();
  };

  window.addEventListener("pointerdown", onInteraction, { once: true, passive: true });
  window.addEventListener("keydown", onInteraction, { once: true, passive: true });
  window.addEventListener("scroll", onInteraction, { once: true, passive: true });

  const w = window as Window & { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number };
  cancelPending =
    typeof w.requestIdleCallback === "function"
      ? armIdle(fire, IDLE_TIMEOUT_MS)
      : armTimeout(fire, FALLBACK_DELAY_MS);
}
