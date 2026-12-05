import * as Sentry from "@sentry/nextjs";
import { readCookieConsent } from "@/lib/analytics/cookieConsent";
import { recordErrorEvent } from "@/lib/monitoring/errorEvents";

/**
 * Checks whether error reporting to Sentry is permitted under current DSN configuration
 * and user cookie consent rules.
 */
export function shouldReportToSentry(): boolean {
  // 0. Support test suite mock injection
  if (typeof globalThis !== "undefined" && (globalThis as any).__mockSentry) {
    return true;
  }

  // 1. DSN Check: Sentry is only enabled if a DSN is configured
  const dsn =
    process.env.NEXT_PUBLIC_SENTRY_DSN ||
    process.env.SENTRY_DSN;
  if (!dsn || !dsn.trim()) {
    return false;
  }

  // 2. Cookie Consent Check: gated behind the shared versioned consent reader
  if (typeof window !== "undefined" && !readCookieConsent()) {
    return false;
  }

  return true;
}


/**
 * Server/edge: there is no instrumentation.ts and auto-instrumentation is off (Cloudflare/next-on-pages module
 * collisions), so sentry.server.config.ts / sentry.edge.config.ts never run and captureException would silently drop
 * server errors. Initialise lazily, once, the first time a server error is reported and no client exists yet.
 * Strict no-op in the browser (the client config handles it) and when the DSN is absent. Never throws.
 */
let serverInitDone = false;
export function ensureServerSentryInit(sdk: { getClient?: () => unknown; init?: (o: Record<string, unknown>) => unknown } = Sentry as never): void {
  if (serverInitDone || typeof window !== "undefined") return;
  serverInitDone = true;
  try {
    const dsn = (process.env.SENTRY_DSN || process.env.NEXT_PUBLIC_SENTRY_DSN || "").trim();
    if (!dsn || typeof sdk.init !== "function") return;
    if (typeof sdk.getClient === "function" && sdk.getClient()) return;
    sdk.init({
      dsn,
      enabled: true,
      tracesSampleRate: 0,
      sendDefaultPii: false,
      beforeSend(event: { user?: Record<string, unknown>; request?: { url?: string; query_string?: unknown; headers?: Record<string, unknown>; cookies?: unknown } }) {
        if (event.user) { delete event.user.ip_address; delete event.user.email; delete event.user.username; delete event.user.id; }
        if (event.request?.headers) {
          for (const h of ["authorization", "cookie", "x-forwarded-for", "cf-connecting-ip"]) delete event.request.headers[h];
        }
        if (event.request) {
          delete event.request.cookies;
          delete event.request.query_string;
          if (typeof event.request.url === "string") event.request.url = event.request.url.split("#")[0].split("?")[0];
        }
        return event;
      },
    });
  } catch {
    // monitoring must never break a request
  }
}

/** Edge isolates can end right after the response; ask the SDK to send queued events. Best effort, never throws. */
function flushOnServer(): void {
  if (typeof window !== "undefined") return;
  try {
    void Promise.resolve(Sentry.flush?.(1500)).catch(() => {});
  } catch {
    // ignore
  }
}

/** Test helper. */
export function resetServerSentryInitForTests(): void {
  serverInitDone = false;
}

/** Same well-formedness rule as the middleware request-id assignment. */
const REQUEST_ID_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;

export interface ReportErrorOptions {
  /** Correlates the Sentry event with the request that produced it. */
  requestId?: string;
}

/**
 * Dispatches the error to Sentry only if consent and DSN logic permit.
 * Never throws, ensuring error boundary fallbacks render reliably.
 * When a well-formed request id is provided the event is tagged with it
 * (`request_id`), so Sentry issues join up with edge logs that carry the
 * same x-request-id.
 */
export function reportErrorToSentry(error: unknown, options?: ReportErrorOptions): void {
  if (!shouldReportToSentry()) {
    return;
  }

  const requestId =
    options?.requestId && REQUEST_ID_PATTERN.test(options.requestId)
      ? options.requestId
      : undefined;

  try {
    const mock = typeof globalThis !== "undefined" ? (globalThis as any).__mockSentry : null;
    if (mock && typeof mock.captureException === "function") {
      mock.captureException(error, requestId ? { requestId } : undefined);
      return;
    }

    if (typeof Sentry?.captureException === "function") {
      ensureServerSentryInit();
      if (requestId && typeof Sentry?.withScope === "function") {
        Sentry.withScope((scope) => {
          scope.setTag("request_id", requestId);
          Sentry.captureException(error);
        });
        flushOnServer();
        return;
      }
      Sentry.captureException(error);
      flushOnServer();
    }
  } catch {
    // Safe no-op on any monitoring dispatch failure
  }
}

/**
 * Server-side convenience: reports an error thrown while handling a request,
 * tagging it with the middleware-assigned x-request-id when present. The
 * request id never comes from the error itself and is pattern-validated
 * before tagging. Also logs the error to public.error_events for /admin/errors
 * (best-effort, independent of Sentry DSN/consent, never throws).
 */
export function reportRequestErrorToSentry(request: Request, error: unknown): void {
  // shortcut: fire-and-forget, so an edge isolate may drop the insert after the response; use waitUntil if rows go missing.
  void recordErrorEvent(request, error);
  try {
    const requestId =
      request?.headers && typeof request.headers.get === "function"
        ? request.headers.get("x-request-id") ?? undefined
        : undefined;
    reportErrorToSentry(error, { requestId });
  } catch {
    // Safe no-op
  }
}
