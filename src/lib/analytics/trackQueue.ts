/**
 * Owner, 11 Dec: one /api/track request at page load, and nothing early.
 *
 * A Pro /jobs load used to issue six: the page view, then one beacon per Core Web Vital (LCP, INP, CLS, TTFB, FCP).
 * Each took 8.0-8.7s, and a browser gives one origin about six connections, so the feed request sat behind analytics
 * and did not fire until 24.2s. What the queue guarantees is that nothing is sent before the page has its own
 * connections: the page view and every metric that lands inside a short coalescing window leave in ONE body.
 *
 * It is not one request per page load. INP and CLS arrive after the window on a real page; each late metric opens a
 * new window and therefore a new request, and `pagehide` or a hidden `visibilitychange` flushes whatever is left. A
 * real load can still send two or three requests - the difference is that none of them goes out ahead of the feed.
 *
 * The listeners and the timer are released as soon as the queue drains, so a singleton queue on every page holds
 * nothing while it is idle (owner, 11 Dec: the lifecycle audit is right to require the pair).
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

/** Named so the listener is removed by the same reference that was added. */
function onPageHide(): void {
  flushTrackEvents();
}

function onVisibilityChange(): void {
  if (typeof document !== "undefined" && document.visibilityState === "hidden") flushTrackEvents();
}

/**
 * Adds or removes the flush listeners. Both directions live in one function on purpose: a listener added and never
 * removed is a leak, and the lifecycle audit pairs them per scope.
 */
function syncFlushListeners(active: boolean): void {
  // A bare or partial window (SSR, a test double) has no listener API: the queue still works, it just has no
  // page-hide flush to attach.
  if (typeof window === "undefined" || typeof (window as any).addEventListener !== "function") return;
  if (typeof document === "undefined" || typeof (document as any).addEventListener !== "function") return;
  if (active) {
    if (listenersAttached) return;
    window.addEventListener("pagehide", onPageHide);
    document.addEventListener("visibilitychange", onVisibilityChange);
    listenersAttached = true;
    return;
  }
  if (!listenersAttached) return;
  window.removeEventListener("pagehide", onPageHide);
  document.removeEventListener("visibilitychange", onVisibilityChange);
  listenersAttached = false;
}

/**
 * Arms the coalescing window. The clear and the set are in one scope so the timer is always paired with its release,
 * and an idle queue holds neither a timer nor a listener.
 */
function scheduleFlush(): void {
  if (timer !== null) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = null;
    flushTrackEvents();
  }, FLUSH_DELAY_MS);
}

function releaseQueueResources(): void {
  if (timer !== null) {
    clearTimeout(timer);
    timer = null;
  }
  syncFlushListeners(false);
}

function post(events: TrackEvent[]): void {
  if (typeof fetch !== "function" || events.length === 0) return;
  // One event keeps the original body shape, so the route's single-event path is unchanged for it.
  const body = JSON.stringify(events.length === 1 ? events[0] : { events });
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  try {
    const token = readClientSession()?.accessToken ?? null;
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

export function flushTrackEvents(): void {
  const events = queue;
  queue = [];
  releaseQueueResources();
  post(events);
}

/** Queue one analytics event. Everything queued in the window leaves in a single request. */
export function enqueueTrackEvent(event: TrackEvent): void {
  if (!event || typeof event !== "object") return;
  queue.push(event);
  syncFlushListeners(true);
  scheduleFlush();
}

/** Test seam: forget anything queued without sending it, and release the listeners and timer. */
export function resetTrackQueue(): void {
  queue = [];
  releaseQueueResources();
}
