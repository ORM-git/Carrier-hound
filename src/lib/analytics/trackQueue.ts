/**
 * Owner, 11 Dec: one /api/track request per page load.
 *
 * A Pro /jobs load used to issue six: the page view, then one beacon per Core Web Vital (LCP, INP, CLS, TTFB, FCP).
 * Each took 8.0-8.7s, and a browser gives one origin about six connections, so the feed request sat behind analytics
 * and did not fire until 24.2s. Batching is the fix: everything the page wants to report leaves together, once.
 *
 * A short coalescing window lets the page view and the metrics that arrive a second later travel in one body. A page
 * the user leaves before the window closes still reports: `pagehide` and a hidden `visibilitychange` flush immediately.
 */

import { readClientSession } from "@/lib/analytics/trackAuth";

export interface TrackEvent {
  eventType?: string;
  [key: string]: unknown;
}

/** Read once at module load so tests can shrink the window; 2000ms covers the vitals a real load reports. */
const FLUSH_DELAY_MS = Math.max(0, parseInt(process.env.NEXT_PUBLIC_TRACK_FLUSH_MS || "2000", 10) || 2000);

let queue: TrackEvent[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;
let listenersAttached = false;

function post(events: TrackEvent[]): void {
  if (typeof fetch !== "function" || events.length === 0) return;
  // One event keeps the original body shape, so the route's single-event path is unchanged for it.
  const body = JSON.stringify(events.length === 1 ? events[0] : { events });
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  try {
    const token = readToken();
    if (token) headers.Authorization = `Bearer ${token}`;
  } catch {
    // No session read available: the server attributes what it can.
  }
  try {
    fetch("/api/track", { method: "POST", headers, body, keepalive: true }).catch(() => {});
  } catch {
    // Analytics never breaks the page.
  }
}

/** The session token, read at flush time so a token restored after the page view is still used. */
function readToken(): string | null {
  try {
    return readClientSession()?.accessToken ?? null;
  } catch {
    return null;
  }
}

export function flushTrackEvents(): void {
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  if (queue.length === 0) return;
  const events = queue;
  queue = [];
  post(events);
}

function attachFlushListeners(): void {
  if (listenersAttached || typeof window === "undefined") return;
  listenersAttached = true;
  window.addEventListener("pagehide", () => flushTrackEvents());
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flushTrackEvents();
  });
}

/** Queue one analytics event. Everything queued in the window leaves in a single request. */
export function enqueueTrackEvent(event: TrackEvent): void {
  if (!event || typeof event !== "object") return;
  queue.push(event);
  attachFlushListeners();
  if (timer) return;
  timer = setTimeout(() => {
    timer = null;
    flushTrackEvents();
  }, FLUSH_DELAY_MS);
}

/** Test seam: forget anything queued without sending it. */
export function resetTrackQueue(): void {
  if (timer) clearTimeout(timer);
  timer = null;
  queue = [];
}
