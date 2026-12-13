import * as Sentry from "@sentry/nextjs";
import { reportErrorToSentry } from "@/lib/monitoring/sentryErrorReporter";
import { recordErrorEvent } from "@/lib/monitoring/errorEvents";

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
