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
import { scrubSentryEvent, scrubSentrySpan } from "./sentryScrub";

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
      `[monitoring] error not sent to Sentry (${reason}); dropped on this page: ${droppedCount}`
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

        // Browser tracing, asked for explicitly (28 Dec 2026). The SDK's default integration list does not include it -
        // enumerated on the installed @sentry/browser 11.10.0: EventFilters, FunctionToString, ConversationId,
        // BrowserApiErrors, Breadcrumbs, Console, GlobalHandlers, LinkedErrors, Dedupe, HttpContext, CultureContext,
        // BrowserSession - so `tracesSampleRate` above had nothing to sample and the client created no pageload or
        // navigation transaction at all. A performance config that reports nothing looks exactly like one that works,
        // which is why this went unnoticed. The rate stays where it is; the route's sample rate is a separate decision.
        integrations: (defaults) => [...defaults, Sentry.browserTracingIntegration()],

        // The SDK populates user.* from instrumentation unless this is off (its
        // default is on), which is where user.ip_address comes from. Off at the
        // source; the scrubber below is the second layer, for every copy the SDK
        // does not attach itself. See lib/monitoring/sentryScrub.ts.
        dataCollection: { userInfo: false },

        // Sanitize any potential PII or tokens before dispatching event
        beforeSend: scrubSentryEvent,
        beforeSendSpan: scrubSentrySpan,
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

/**
 * The browser SDK if it has already been fetched, and `null` if it has not (28 Dec 2026).
 *
 * The client SDK is loaded lazily - after idle, on first interaction, or on first error - so most of a first load runs
 * before it exists. A caller that wants to wrap client work in a span must not wait for the SDK to arrive: that would
 * delay the work behind a download and defeat the lazy load. It asks here, and runs untouched when the answer is null.
 */
export function peekSentryClient(): SentryModule | null {
  return loaded;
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
 * Server-side capture. The browser SDK is the wrong tool on the server: nothing
 * imports sentry.server.config.ts or sentry.edge.config.ts here (there is no
 * instrumentation hook), so Sentry never initialises and every server error used
 * to be queued for a loader that only exists in a browser. This posts the event
 * straight to the DSN's envelope endpoint instead - same DSN, same project, no
 * client SDK, no build change. Never throws and never rejects: a failed report
 * must never become a failed response.
 */
function isServerRuntime(): boolean {
  return typeof window === "undefined";
}

const ENVELOPE_TIMEOUT_MS = 2_000;
const MAX_FRAMES = 50;

export interface ParsedDsn {
  envelopeUrl: string;
  dsn: string;
  publicKey: string;
  projectId: string;
}

/** Splits a DSN into what the envelope endpoint needs; null on anything malformed. */
export function parseDsn(dsn: string): ParsedDsn | null {
  try {
    const trimmed = dsn.trim();
    const schemeEnd = trimmed.indexOf("://");
    const at = trimmed.lastIndexOf("@");
    if (schemeEnd < 0 || at <= schemeEnd) return null;
    const publicKey = trimmed.slice(schemeEnd + 3, at);
    const rest = trimmed.slice(at + 1);
    const slash = rest.indexOf("/");
    if (slash < 0) return null;
    const host = rest.slice(0, slash);
    const projectId = rest.slice(slash + 1).replace(/\/+$/, "");
    if (!publicKey || !host || !/^\d+$/.test(projectId)) return null;
    return {
      envelopeUrl:
        "https://" +
        host +
        "/api/" +
        projectId +
        "/envelope/?sentry_key=" +
        encodeURIComponent(publicKey) +
        "&sentry_version=7&sentry_client=cm-server/1",
      dsn: trimmed,
      publicKey,
      projectId,
    };
  } catch {
    return null;
  }
}

function eventIdHex(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

interface StackFrame {
  filename?: string;
  function?: string;
  lineno?: number;
  colno?: number;
}

/** "at fn (file:1:2)" / "at file:1:2" -> a Sentry frame. Returned oldest-first. */
export function parseStackFrames(stack: string): StackFrame[] {
  const frames: StackFrame[] = [];
  for (const line of stack.split("\n").slice(1)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("at ")) continue;
    const body = trimmed.slice(3);
    const paren = body.lastIndexOf(" (");
    const where = paren >= 0 ? body.slice(paren + 2).replace(/\)$/, "") : body;
    const fn = paren >= 0 ? body.slice(0, paren) : undefined;
    const frame: StackFrame = {};
    const m = where.match(/^(.*):(\d+):(\d+)$/);
    if (m) {
      frame.filename = m[1];
      frame.lineno = Number(m[2]);
      frame.colno = Number(m[3]);
    } else {
      frame.filename = where;
    }
    if (fn) frame.function = fn;
    frames.push(frame);
    if (frames.length >= MAX_FRAMES) break;
  }
  return frames.reverse();
}

/** Builds the three envelope lines for one error event. Exported for the tests. */
export function buildSentryEnvelope(
  dsn: string,
  error: unknown,
  requestId?: string
): { url: string; body: string; eventId: string } | null {
  const parsed = parseDsn(dsn);
  if (!parsed) return null;
  const eventId = eventIdHex();
  const err = error instanceof Error ? error : null;
  const type = err ? err.name || "Error" : "Error";
  const value = err ? err.message : String(error);
  const frames = err && err.stack ? parseStackFrames(err.stack) : [];
  const event: Record<string, unknown> = {
    event_id: eventId,
    timestamp: Date.now() / 1000,
    platform: "javascript",
    level: "error",
    environment: process.env.NODE_ENV || "production",
    logger: "cm-server",
    tags: requestId ? { request_id: requestId } : {},
    exception: {
      values: [{ type, value, ...(frames.length ? { stacktrace: { frames } } : {}) }],
    },
  };
  if (process.env.CF_PAGES_COMMIT_SHA) event.release = process.env.CF_PAGES_COMMIT_SHA;
  const header = JSON.stringify({
    event_id: eventId,
    sent_at: new Date().toISOString(),
    dsn: parsed.dsn,
  });
  const item = JSON.stringify({ type: "event" });
  return {
    url: parsed.envelopeUrl,
    body: header + "\n" + item + "\n" + JSON.stringify(event),
    eventId,
  };
}

/**
 * Posts one error to the DSN's envelope endpoint. Returns the pending request so
 * the caller can hand it to the runtime's waitUntil and keep it alive past the
 * response; null when this is not a server runtime or no DSN is configured.
 */
export function captureWithSentryServer(error: unknown, requestId?: string): Promise<void> | null {
  try {
    if (!isServerRuntime()) return null;
    const dsn = sentryDsn();
    if (!dsn) return null;
    const envelope = buildSentryEnvelope(dsn, error, requestId);
    if (!envelope) {
      noteDrop("server envelope could not be built");
      return null;
    }
    return postEnvelope(envelope);
  } catch {
    noteDrop("server envelope dispatch failed");
    return null;
  }
}

/**
 * Posts one envelope. The abort timer is armed and cleared in this same function
 * scope, in a try/finally, so it is cleared on success, on failure and when the
 * fetch itself throws: no timer outlives the request that armed it. Never throws
 * and never rejects - a failed report must not become a failed response.
 */
async function postEnvelope(envelope: { url: string; body: string }): Promise<void> {
  const controller = typeof AbortController === "function" ? new AbortController() : null;
  const timer = setTimeout(() => {
    try {
      controller?.abort();
    } catch {
      /* ignore */
    }
  }, ENVELOPE_TIMEOUT_MS);
  try {
    await fetch(envelope.url, {
      method: "POST",
      headers: { "content-type": "application/x-sentry-envelope" },
      body: envelope.body,
      ...(controller ? { signal: controller.signal } : {}),
    });
  } catch {
    noteDrop("server envelope post failed");
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The server send started by the last captureWithSentry call, so a route handler
 * can keep it alive past the response with waitUntil. Cleared on read.
 */
let lastServerSend: Promise<void> | null = null;

export function takeServerSend(): Promise<void> | null {
  const pending = lastServerSend;
  lastServerSend = null;
  return pending;
}

/**
 * Sends one error to Sentry, loading the SDK first if it is not there yet.
 * Mirrors the previous synchronous `Sentry.captureException` call shape,
 * including the optional `request_id` tag.
 */
export function captureWithSentry(error: unknown, requestId?: string): void {
  // Server runtimes have no browser SDK to load, so they post the event directly.
  // The browser path below is unchanged.
  if (isServerRuntime()) {
    lastServerSend = captureWithSentryServer(error, requestId);
    return;
  }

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

  const w = window as Window & {
    requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
  };
  cancelPending =
    typeof w.requestIdleCallback === "function"
      ? armIdle(fire, IDLE_TIMEOUT_MS)
      : armTimeout(fire, FALLBACK_DELAY_MS);
}
