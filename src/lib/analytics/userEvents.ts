// Client capture of per-user behaviour events, consent-gated (same gate as page views) and signed-in only.
// Events are batched and sent with fetch(keepalive) plus the session Bearer token; nothing is sent without consent or a session.
import { readCookieConsent } from "./cookieConsent";
import { readTrackSession } from "./trackAuth";

export type UserEventType = "feed_impression" | "login" | "job_click" | "filter_change" | "search";
interface QueuedEvent { type: UserEventType; path: string; sessionId: string; clientTs: string; properties: Record<string, unknown> }

const FLUSH_MS = 3000;
const MAX_QUEUE = 50;
const LOGIN_SEEN_KEY = "cm_last_login_seen";
const JOB_HREF_ID = /[?&]id=([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i;
// Params that describe paging, not a user choice.
const NON_FILTER_PARAMS = new Set(["page", "pageSize", "cursor"]);

let queue: QueuedEvent[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;
let lastFilterSig: string | null = null;
let lastSearch: string | null = null;

function newSessionId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function sessionId(): string {
  try {
    let id = sessionStorage.getItem("cm_ev_sid");
    if (!id) { id = newSessionId(); sessionStorage.setItem("cm_ev_sid", id); }
    return id;
  } catch { return "na"; }
}

function scheduleFlush(): void {
  if (timer) clearTimeout(timer);
  timer = setTimeout(flushUserEvents, FLUSH_MS);
}

export function flushUserEvents(): void {
  if (timer) { clearTimeout(timer); timer = null; }
  if (typeof window === "undefined" || queue.length === 0) return;
  const batch = queue.splice(0, 25);
  if (!readCookieConsent()) { queue = []; return; }
  const session = readTrackSession(localStorage);
  if (!session?.accessToken) return; // signed-out or expired: drop, never send anonymously
  try {
    void fetch("/api/events", {
      method: "POST", keepalive: true,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.accessToken}` },
      body: JSON.stringify({ events: batch }),
    }).catch(() => {});
  } catch { /* analytics never breaks the app */ }
  if (queue.length) scheduleFlush();
}

export function trackUserEvent(type: UserEventType, properties: Record<string, unknown> = {}): void {
  try {
    if (typeof window === "undefined" || !readCookieConsent()) return; // consent gate: nothing is even queued
    installUserEventListeners();
    if (queue.length >= MAX_QUEUE) queue.shift();
    queue.push({ type, path: window.location.pathname + window.location.search, sessionId: sessionId(), clientTs: new Date().toISOString(), properties });
    if (!timer) scheduleFlush();
  } catch { /* ignore */ }
}

/** Jobs shown for one feed/search response, plus the filter and search choices that produced it. */
export function trackFeedImpression(input: { source: "recommended" | "search"; params: URLSearchParams; jobIds: string[]; totalCount?: number | null }): void {
  const filters: Record<string, string | string[]> = {};
  input.params.forEach((v, k) => {
    if (NON_FILTER_PARAMS.has(k) || k === "q" || k === "search" || v === "") return;
    const cur = filters[k];
    filters[k] = cur === undefined ? v : Array.isArray(cur) ? [...cur, v] : [cur, v];
  });
  const page = parseInt(input.params.get("page") || "1", 10);
  const pageSize = parseInt(input.params.get("pageSize") || "0", 10);
  trackUserEvent("feed_impression", { source: input.source, page, pageSize: pageSize || null, jobIds: input.jobIds.slice(0, 100), totalCount: input.totalCount ?? null, filters });
  // Filter and search choices are recorded when they change, not on every page of results.
  const sig = JSON.stringify(Object.entries(filters).sort());
  if (lastFilterSig !== null && sig !== lastFilterSig && Object.keys(filters).length > 0) trackUserEvent("filter_change", { filters });
  lastFilterSig = sig;
  const q = (input.params.get("q") || input.params.get("search") || "").trim();
  if (q && q !== lastSearch) trackUserEvent("search", { query: q });
  lastSearch = q || null;
  maybeTrackLogin();
}

/** One login event per new sign-in: compares the session user's last_sign_in_at with the last one this browser reported. */
export function maybeTrackLogin(): void {
  try {
    if (typeof window === "undefined" || !readCookieConsent()) return;
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key || !key.startsWith("sb-") || !key.includes("-auth-token")) continue;
      const parsed = JSON.parse(localStorage.getItem(key) || "{}");
      const at: unknown = parsed?.user?.last_sign_in_at;
      if (typeof at !== "string" || !parsed?.user?.id) continue;
      const seen = localStorage.getItem(LOGIN_SEEN_KEY);
      if (seen === `${parsed.user.id}|${at}`) return;
      localStorage.setItem(LOGIN_SEEN_KEY, `${parsed.user.id}|${at}`);
      trackUserEvent("login", { signInAt: at, provider: parsed?.user?.app_metadata?.provider ?? null });
      return;
    }
  } catch { /* ignore */ }
}

function onDocumentClick(ev: Event): void {
  try {
    const el = (ev.target as Element | null)?.closest?.("a[href], [data-job-id]");
    if (!el) return;
    const dataId = el.getAttribute("data-job-id");
    const href = el.getAttribute("href") || "";
    const id = dataId || JOB_HREF_ID.exec(href)?.[1];
    if (id) trackUserEvent("job_click", { jobId: id, target: el.tagName.toLowerCase() });
  } catch { /* ignore */ }
}

function onVisibilityChange(): void {
  if (document.visibilityState === "hidden") flushUserEvents();
}

let listenersOn = false;

/** Adds (on=true) or removes (on=false) the capture listeners: one delegated click listener for job links (?id=<uuid> or data-job-id) plus flush-on-hide. */
export function setUserEventListeners(on: boolean): void {
  if (typeof document === "undefined" || listenersOn === on) return;
  listenersOn = on;
  if (on) {
    document.addEventListener("click", onDocumentClick, { capture: true, passive: true });
    window.addEventListener("pagehide", flushUserEvents);
    document.addEventListener("visibilitychange", onVisibilityChange);
  } else {
    document.removeEventListener("click", onDocumentClick, { capture: true });
    window.removeEventListener("pagehide", flushUserEvents);
    document.removeEventListener("visibilitychange", onVisibilityChange);
  }
}

export function installUserEventListeners(): void { setUserEventListeners(true); }

/** Test helper: resets module state. */
export function __resetUserEventsForTests(): void { setUserEventListeners(false); queue = []; if (timer) clearTimeout(timer); timer = null; lastFilterSig = null; lastSearch = null; }
