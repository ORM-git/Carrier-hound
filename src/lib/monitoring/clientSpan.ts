import { peekSentryClient } from "./sentryClient";

type SpanSdk = {
  startSpan?: (context: { name: string; op: string }, callback: (span?: unknown) => unknown) => unknown;
};

/**
 * Runs `fn` inside a named Sentry span when the browser SDK is already loaded, and runs it untouched when it is not.
 *
 * Why this exists (28 Dec 2026): `/profile` is slow intermittently - one cold load in six, measured at 14 s, 14 s and
 * 12.4 s against 1.5 s and 601 ms on the same build - with zero long tasks, TBT 0 and every read under 2 s. A trace of
 * that load would name the phase. There is no such trace: `sentryClient.ts` sets `tracesSampleRate` but asks for no
 * integration, and browser tracing is not among the SDK's defaults, so the client creates no transactions at all and 5%
 * of nothing is nothing.
 *
 * Two constraints this deliberately does not fight:
 * - the SDK is loaded lazily (after idle, on first interaction, on first error), so on many loads it does not exist yet.
 *   Waiting for it here would delay the work behind a download and defeat the lazy load, so a missing SDK means "run
 *   untouched", not "load it now";
 * - server and edge auto-instrumentation are off by design (`docs/tracing-enablement-spike.md`: `@cloudflare/next-pages`
 *   duplicate-module failures), so this span has no server parent and that is intended.
 */
export function withClientSpan<T>(name: string, op: string, fn: () => Promise<T> | T): Promise<T> | T {
  const sdk = peekSentryClient() as SpanSdk | null;
  if (!sdk?.startSpan) return fn();

  let callbackRan = false;
  try {
    return sdk.startSpan({ name, op }, () => {
      callbackRan = true;
      return fn();
    }) as Promise<T> | T;
  } catch (err) {
    // A synchronous throw from the SDK before it reached the callback must not swallow the work. Once the callback has
    // run, the throw is the caller's own error and belongs to the caller.
    if (callbackRan) throw err;
    return fn();
  }
}
