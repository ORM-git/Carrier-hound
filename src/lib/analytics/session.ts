/**
 * Session bookkeeping for the retention events (session_started, session_ended, return_visit).
 *
 * PostHog already has its own session id, but it cannot tell us "this browser came back on a later day"
 * across a session boundary without a server round trip, and the product question behind return_visit is
 * exactly that. So the browser keeps one small record: a session id, when it started, how many pageviews
 * it has seen, how many sessions this browser has had, and when the last one was seen.
 *
 * Boundaries follow the usual rule: a gap of 30 minutes or more since the last pageview starts a new
 * session; a fresh load with a recent session continues it. Everything here is pure over an injected
 * storage and clock so the tests drive time directly instead of waiting.
 */

export const SESSION_STORAGE_KEY = "cm_session_state";
export const SESSION_IDLE_MS = 30 * 60 * 1000;

export interface SessionState {
  id: string;
  startedAt: number;
  lastSeenAt: number;
  pageCount: number;
  sessionCount: number;
}

export interface SessionStart {
  isNewSession: boolean;
  isReturning: boolean;
  sessionCount: number;
  daysSinceLastVisit: number | null;
  landingPath: string;
}

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function newId(now: number): string {
  try {
    const cryptoObj = (globalThis as any).crypto;
    if (cryptoObj?.randomUUID) return cryptoObj.randomUUID();
  } catch {
    // fall through
  }
  return `s-${now}-${Math.random().toString(36).slice(2, 10)}`;
}

export function readSessionState(storage: StorageLike | null | undefined): SessionState | null {
  try {
    if (!storage) return null;
    const raw = storage.getItem(SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    if (typeof parsed.id !== "string" || typeof parsed.startedAt !== "number") return null;
    return {
      id: parsed.id,
      startedAt: parsed.startedAt,
      lastSeenAt: typeof parsed.lastSeenAt === "number" ? parsed.lastSeenAt : parsed.startedAt,
      pageCount: typeof parsed.pageCount === "number" ? parsed.pageCount : 0,
      sessionCount: typeof parsed.sessionCount === "number" ? parsed.sessionCount : 1,
    };
  } catch {
    return null;
  }
}

function write(storage: StorageLike | null | undefined, state: SessionState): void {
  try {
    storage?.setItem(SESSION_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // storage full or blocked: the session still works, it just cannot be remembered
  }
}

/**
 * Called once per pageview. Continues the session when the last pageview was under the idle window
 * (a fresh load inside the window included), otherwise starts a new one.
 */
export function startOrContinueSession(
  storage: StorageLike | null | undefined,
  now: number,
  path: string
): SessionStart {
  const existing = readSessionState(storage);
  const continuing = existing !== null && now - existing.lastSeenAt < SESSION_IDLE_MS;
  if (existing && continuing) {
    write(storage, { ...existing, lastSeenAt: now, pageCount: existing.pageCount + 1 });
    return {
      isNewSession: false,
      isReturning: existing.sessionCount > 1,
      sessionCount: existing.sessionCount,
      daysSinceLastVisit: null,
      landingPath: path,
    };
  }
  const sessionCount = (existing?.sessionCount ?? 0) + 1;
  const daysSinceLastVisit =
    existing && existing.lastSeenAt > 0
      ? Math.floor((now - existing.lastSeenAt) / (24 * 60 * 60 * 1000))
      : null;
  write(storage, {
    id: newId(now),
    startedAt: now,
    lastSeenAt: now,
    pageCount: 1,
    sessionCount,
  });
  return {
    isNewSession: true,
    isReturning: sessionCount > 1,
    sessionCount,
    daysSinceLastVisit,
    landingPath: path,
  };
}

/** Session length and page count at the end of a session. Null when there is no session to end. */
export function endSession(
  storage: StorageLike | null | undefined,
  now: number
): { duration_ms: number; page_count: number } | null {
  const state = readSessionState(storage);
  if (!state) return null;
  return {
    duration_ms: Math.max(0, now - state.startedAt),
    page_count: state.pageCount,
  };
}
