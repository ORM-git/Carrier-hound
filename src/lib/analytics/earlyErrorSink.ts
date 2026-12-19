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

/**
 * A script that failed to load is not an exception, and it is not noise either.
 *
 * Main, 19 Dec 2026, on the queue item "PostHog ScriptLoadError beacon filter at capture": dropping the name outright
 * would make an ad blocker eating a chunk and a deploy that genuinely fails to serve one look identical, which is the
 * one trade not to make on the only path that reports client errors. So it leaves `$exception` and keeps its own
 * signal: `cm_script_load_failed`, carrying the chunk URL, so a spike is still visible and a real broken chunk is still
 * findable. The event name is its own so the two never have to be told apart by a property.
 */
const SCRIPT_LOAD_ERROR = "ScriptLoadError";
const SCRIPT_LOAD_EVENT = "cm_script_load_failed";

export function installEarlyErrorSink(): void {
  if (typeof window === "undefined") return;
  const w = window as unknown as { __cmEarlyErrorSink?: (e: unknown) => void; __cmEarlyErrors?: unknown[] };
  w.__cmEarlyErrorSink = (entry: unknown) => {
    const e = (entry ?? {}) as EarlyEntry;
    // Captured before consent, or captured by a script that predates the stamp: never sent, whatever the drain sees
    // now. The drain calls this same function, so both paths are gated here rather than in the loop.
    if (e.consent !== true) return;
    const name = text(e.error_name, MAX_NAME);
    const message = text(e.error_message, MAX_MESSAGE);
    if (name === SCRIPT_LOAD_ERROR) {
      phCapture(SCRIPT_LOAD_EVENT, {
        // The chunk URL is the whole point of the signal: it says which asset did not arrive.
        chunk: message,
        route: text(e.route, 200),
        early: true,
      });
      return;
    }
    phCapture("$exception", {
      error_name: name,
      error_message: message,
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
