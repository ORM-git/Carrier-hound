// Session bookkeeping for the retention events: boundaries, counts and return visits, driven by an
// injected storage and clock so nothing here waits on real time.
import { describe, expect, it } from "vitest";
import {
  SESSION_IDLE_MS,
  SESSION_STORAGE_KEY,
  endSession,
  readSessionState,
  startOrContinueSession,
} from "@/lib/analytics/session";

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    map,
  };
}

const T0 = Date.UTC(2026, 11, 12, 12, 30, 0); // 12 Dec 2026 18:00 IST

describe("startOrContinueSession", () => {
  it("starts a session on a fresh browser and counts the pageview", () => {
    const storage = memoryStorage();
    const start = startOrContinueSession(storage, T0, "/jobs");
    expect(start.isNewSession).toBe(true);
    expect(start.isReturning).toBe(false);
    expect(start.sessionCount).toBe(1);
    expect(start.daysSinceLastVisit).toBeNull();
    expect(readSessionState(storage)?.pageCount).toBe(1);
  });

  it("continues the same session inside the idle window, without a new session_started", () => {
    const storage = memoryStorage();
    startOrContinueSession(storage, T0, "/jobs");
    const second = startOrContinueSession(storage, T0 + SESSION_IDLE_MS - 1000, "/pricing");
    expect(second.isNewSession).toBe(false);
    expect(second.sessionCount).toBe(1);
    expect(readSessionState(storage)?.pageCount).toBe(2);
  });

  it("starts a new session after the idle window and reports the gap in days", () => {
    const storage = memoryStorage();
    startOrContinueSession(storage, T0, "/jobs");
    const later = startOrContinueSession(storage, T0 + 3 * 24 * 60 * 60 * 1000, "/jobs");
    expect(later.isNewSession).toBe(true);
    expect(later.sessionCount).toBe(2);
    expect(later.isReturning).toBe(true);
    expect(later.daysSinceLastVisit).toBe(3);
  });

  it("counts a same-day return as a new session but not a return_visit day", () => {
    const storage = memoryStorage();
    startOrContinueSession(storage, T0, "/jobs");
    const sameDay = startOrContinueSession(storage, T0 + SESSION_IDLE_MS + 60_000, "/jobs");
    expect(sameDay.isNewSession).toBe(true);
    expect(sameDay.daysSinceLastVisit).toBe(0);
  });

  it("survives a storage that throws", () => {
    const broken = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    };
    const start = startOrContinueSession(broken, T0, "/jobs");
    expect(start.isNewSession).toBe(true);
    expect(start.sessionCount).toBe(1);
  });

  it("ignores a corrupt stored record instead of throwing", () => {
    const storage = memoryStorage();
    storage.setItem(SESSION_STORAGE_KEY, "{not json");
    expect(readSessionState(storage)).toBeNull();
    expect(startOrContinueSession(storage, T0, "/jobs").isNewSession).toBe(true);
  });
});

describe("endSession", () => {
  it("reports the session's length and page count", () => {
    const storage = memoryStorage();
    startOrContinueSession(storage, T0, "/jobs");
    startOrContinueSession(storage, T0 + 60_000, "/pricing");
    const ended = endSession(storage, T0 + 120_000);
    expect(ended).toEqual({ duration_ms: 120_000, page_count: 2 });
  });

  it("reports nothing when there is no session", () => {
    expect(endSession(memoryStorage(), T0)).toBeNull();
  });
});
