/**
 * Client errors into PostHog, alongside Sentry.
 *
 * Owner, 18 Dec 2026: PostHog had no `$exception` events at all, so a landing-page visitor who hit an error before
 * leaving was invisible in the funnel - the read could see that they left, never that the page broke on them. Sentry
 * keeps its own reporting untouched; this is a second, cheaper record aimed at the funnel question.
 *
 * What is sent, and nothing else: the error name, the message cut to 200 characters, a count of stack frames, and the
 * route. Never the stack itself, never a payload, never anything a page was rendering.
 *
 * Bounded three ways, because an error can fire in a loop:
 *   - one event per distinct signature per page load (route + name + message),
 *   - at most MAX_SIGNATURES distinct signatures per page load,
 *   - and nothing at all without analytics consent: phCapture returns before it captures, so a visitor who has not
 *     consented sends no event, not a reduced one.
 */
import { phCapture } from "@/lib/analytics/posthog";

/** One event per distinct signature per page load. */
const seen = new Set<string>();
/** A page that throws a thousand different errors still sends at most this many. */
export const MAX_SIGNATURES = 20;
export const MAX_NAME_CHARS = 80;
export const MAX_MESSAGE_CHARS = 200;

/** The dedupe key: route + name + message. Two identical errors on one page are one fact. */
export function errorSignature(name: string, message: string, route: string): string {
  return `${route}|${name}|${message}`;
}

/** Stack frames counted, never sent: how deep it went is useful, the frames themselves are not. */
export function frameCountOf(stack: unknown): number {
  if (typeof stack !== "string" || !stack.trim()) return 0;
  return stack.split("\n").filter((line) => /^\s+at\s/.test(line)).length;
}

function text(value: unknown, max: number): string {
  const raw = typeof value === "string" ? value : value === undefined || value === null ? "" : String(value);
  return raw.length > max ? `${raw.slice(0, max)}…` : raw;
}

/**
 * Record one client error. Safe to call from an error handler: it never throws, and it is a no-op once the page has
 * used up its signatures.
 */
export function reportClientError(error: unknown, route?: string): void {
  try {
    const err = (error ?? {}) as { name?: unknown; message?: unknown; stack?: unknown };
    const path = route ?? (typeof window !== "undefined" ? window.location.pathname : "");
    const name = text(err.name || "Error", MAX_NAME_CHARS);
    const message = text(err.message, MAX_MESSAGE_CHARS);
    const signature = errorSignature(name, message, path);
    if (seen.has(signature)) return;
    if (seen.size >= MAX_SIGNATURES) return;
    seen.add(signature);
    phCapture("$exception", {
      // PostHog's ingestion rejects a client `$exception` that has no `$exception_list` ("serde error: missing field
      // `$exception_list`"), which is why every client error this module sent was dropped at the door. One entry, in
      // the shape the SDK sends: type and value, marked handled because it came from our handler rather than from the
      // SDK's own instrumentation. No stacktrace object: we deliberately never send frames.
      $exception_list: [
        {
          type: name,
          value: message,
          mechanism: { handled: true, synthetic: false },
        },
      ],
      error_name: name,
      error_message: message,
      frame_count: frameCountOf(err.stack),
      route: path,
    });
  } catch {
    // fail-open: analytics never breaks a page, and an error handler must not throw
  }
}

/** Test seam: forget what this page load has already sent. */
export function resetErrorCapture(): void {
  seen.clear();
}

/** Uncaught errors and unhandled rejections, named at module scope so the pairing is visible to the lifecycle guard. */
const onWindowError = (event: ErrorEvent) => reportClientError(event.error ?? { message: event.message });
const onUnhandledRejection = (event: PromiseRejectionEvent) => reportClientError(event.reason);

/**
 * Take the two listeners back off. Installed once at client boot and never torn down in the app - the page ending is
 * the teardown - but kept as a real function rather than a closure so the add/remove pair is one the lifecycle guard can
 * see, and so a test can undo the install.
 */
export function uninstallErrorCapture(): void {
  if (typeof window === "undefined") return;
  window.removeEventListener("error", onWindowError);
  window.removeEventListener("unhandledrejection", onUnhandledRejection);
}

/** Listen for uncaught errors and unhandled rejections. Called once from the client entry. */
export function installErrorCapture(): () => void {
  if (typeof window === "undefined") return uninstallErrorCapture;
  window.addEventListener("error", onWindowError);
  window.addEventListener("unhandledrejection", onUnhandledRejection);
  return uninstallErrorCapture;
}
