import * as Sentry from "@sentry/nextjs";
import { reportErrorToSentry } from "@/lib/monitoring/sentryErrorReporter";
import { recordErrorEvent } from "@/lib/monitoring/errorEvents";
import { takeServerSend } from "@/lib/monitoring/sentryClient";

/**
 * Server-side convenience: reports an error thrown while handling a request,
 * tagging it with the middleware-assigned x-request-id when present. The
 * request id never comes from the error itself and is pattern-validated
 * before tagging. Also logs the error to public.error_events for /admin/errors
 * (best-effort, independent of Sentry DSN/consent, never throws).
 *
 * This lives apart from sentryErrorReporter.ts so the browser bundle keeps the
 * SDK out of its static import graph: the reporter module is imported by
 * components that mount in the root layout, while this one is imported only by
 * server route handlers, where the SDK is initialised by sentry.server.config.ts
 * and sentry.edge.config.ts.
 */
/**
 * Hands a pending write to the runtime so it outlives the response. An edge
 * isolate may tear down as soon as the response goes out, which is how a
 * reported error could vanish from both error_events and Sentry. waitUntil is
 * present on Cloudflare (next-on-pages) and absent everywhere else, so the
 * fallback is the old fire-and-forget.
 */
function keepAlive(pending: Promise<unknown> | null): void {
  if (!pending) return;
  try {
    // Read next-on-pages' request context off the global it parks it on, rather
    // than importing the package: that import pulls in "server-only" and makes
    // this module unloadable anywhere else, including the jsdom tests.
    const store = (globalThis as Record<symbol, { ctx?: { waitUntil?: (p: Promise<unknown>) => void } } | undefined>)[
      Symbol.for("__cloudflare-request-context__")
    ];
    const ctx = store?.ctx;
    if (ctx && typeof ctx.waitUntil === "function") {
      ctx.waitUntil(pending);
      return;
    }
  } catch {
    // Not on Cloudflare, or no request context: fall through.
  }
  void pending;
}

export function reportRequestErrorToSentry(request: Request, error: unknown): void {
  keepAlive(recordErrorEvent(request, error));
  try {
    const requestId =
      request?.headers && typeof request.headers.get === "function"
        ? request.headers.get("x-request-id") ?? undefined
        : undefined;
    reportErrorToSentry(error, { requestId });
    keepAlive(takeServerSend());
  } catch {
    // Safe no-op
  }
}

/**
 * True when the server SDK has an active client. Used by tests and by route
 * handlers that want to know whether Sentry will receive the event.
 */
export function isServerSentryInitialised(): boolean {
  try {
    return Boolean(Sentry.getClient());
  } catch {
    return false;
  }
}
