/**
 * Where the inline head script's buffered errors go once the app is alive.
 *
 * The script (see EarlyErrorCatcher) runs before any of our code and cannot import anything, so it buffers into
 * `window.__cmEarlyErrors` and, from then on, hands each entry to `window.__cmEarlyErrorSink`. This installs that sink
 * and drains what was buffered before it existed.
 *
 * Consent is decided at CAPTURE, not at drain (owner, 18 Dec 2026). phCapture reads consent when it is called, so a
 * one-shot drain that simply handed the buffer to it would send everything the buffer holds to a visitor who agreed
 * between the capture and the drain - errors from before they agreed. The head script therefore stamps every entry
 * with whether consent was present at that moment, and this sink drops anything not stamped true. An unstamped entry
 * (a script cached from a build before the stamp existed) is dropped too: it cannot be shown to be post-consent.
 *
 * Errors recorded before 22 Dec 2026 are rejection records, not error records. Until the `$exception_list` fix that
 * day, PostHog's ingestion rejected every `$exception` this sink sent (`serde error: missing field $exception_list`),
 * so what PostHog stored was the rejection. Read an early-error count from before that date as a count of rejections.
 */
import { phCapture } from "@/lib/analytics/posthog";

const MAX_NAME = 80;
const MAX_MESSAGE = 200;
const MAX_ENTRIES = 20;

type EarlyEntry = { error_name?: unknown; error_message?: unknown; route?: unknown; consent?: unknown };

function text(value: unknown, max: number): string {
  const raw = typeof value === "string" ? value : value === undefined || value === null ? "" : String(value);
  return raw.length > max ? `${raw.slice(0, max)}…` : raw;
}

export function installEarlyErrorSink(): void {
  if (typeof window === "undefined") return;
  const w = window as unknown as { __cmEarlyErrorSink?: (e: unknown) => void; __cmEarlyErrors?: unknown[] };
  w.__cmEarlyErrorSink = (entry: unknown) => {
    const e = (entry ?? {}) as EarlyEntry;
    // Captured before consent, or captured by a script that predates the stamp: never sent, whatever the drain sees
    // now. The drain calls this same function, so both paths are gated here rather than in the loop.
    if (e.consent !== true) return;
    phCapture("$exception", {
      // PostHog's ingestion rejects a client `$exception` that has no `$exception_list` ("serde error: missing
      // field `$exception_list`"), so every early error this sink sent was dropped at the door and the event we
      // stored was the rejection, not the error. Same shape errorCapture.ts sends: one entry, type and value,
      // marked handled because it came from our handler rather than the SDK's own instrumentation.
      $exception_list: [
        {
          type: text(e.error_name, MAX_NAME),
          value: text(e.error_message, MAX_MESSAGE),
          mechanism: { handled: true, synthetic: false },
        },
      ],
      error_name: text(e.error_name, MAX_NAME),
      error_message: text(e.error_message, MAX_MESSAGE),
      // No stack from a script that had no bundle to walk: the count is honestly zero rather than invented.
      frame_count: 0,
      route: text(e.route, 200),
      early: true,
    });
  };
  // The early path stops here. From this point the post-load capture owns errors; leaving the head script listening
  // would record every error twice, once early and once normal.
  (w as unknown as { __cmEarlyErrorStop?: boolean }).__cmEarlyErrorStop = true;
  const buffered = Array.isArray(w.__cmEarlyErrors) ? w.__cmEarlyErrors : [];
  w.__cmEarlyErrors = [];
  for (const entry of buffered.slice(0, MAX_ENTRIES)) w.__cmEarlyErrorSink(entry);
}
