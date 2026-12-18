/**
 * Where the inline head script's buffered errors go once the app is alive.
 *
 * The script (see EarlyErrorCatcher) runs before any of our code and cannot import anything, so it buffers into
 * `window.__cmEarlyErrors` and, from then on, hands each entry to `window.__cmEarlyErrorSink`. This installs that sink
 * and drains what was buffered before it existed. Everything goes through phCapture, so a visitor who has not consented
 * sends nothing - and because the buffer is drained through the same call, an entry captured before consent is not sent
 * later either; it is simply never sent.
 */
import { phCapture } from "@/lib/analytics/posthog";

const MAX_NAME = 80;
const MAX_MESSAGE = 200;
const MAX_ENTRIES = 20;

type EarlyEntry = { error_name?: unknown; error_message?: unknown; route?: unknown };

function text(value: unknown, max: number): string {
  const raw = typeof value === "string" ? value : value === undefined || value === null ? "" : String(value);
  return raw.length > max ? `${raw.slice(0, max)}…` : raw;
}

export function installEarlyErrorSink(): void {
  if (typeof window === "undefined") return;
  const w = window as unknown as { __cmEarlyErrorSink?: (e: unknown) => void; __cmEarlyErrors?: unknown[] };
  w.__cmEarlyErrorSink = (entry: unknown) => {
    const e = (entry ?? {}) as EarlyEntry;
    phCapture("$exception", {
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
