import { describe, expect, it } from "vitest";
import {
  DEFAULT_COMPLETE_MISS_THRESHOLD,
  EXPIRY_POLICY_VERSION,
  classifyArrival,
  consecutiveCompleteMisses,
  evaluateExpiry,
  type BoardFetchRecord,
} from "../expiryPolicy";

const fetch = (id: string, at: string, complete: boolean, seen: string[] = []): BoardFetchRecord =>
  ({ fetchId: id, finishedAt: at, complete, seenJobKeys: seen });
const T = (h: number) => `2026-11-${String(20 + h).padStart(2, "0")}T06:00:00.000Z`;

describe("row 80 guarded expiry and repost model (offline contract, unwired)", () => {
  it("is versioned, with a proposed default of 3 consecutive complete misses", () => {
    expect(EXPIRY_POLICY_VERSION).toBe("guarded-expiry-v1");
    expect(DEFAULT_COMPLETE_MISS_THRESHOLD).toBe(3);
  });

  it("expires only after N consecutive complete fetches each miss the job", () => {
    const fs = [fetch("f3", T(3), true), fetch("f2", T(2), true), fetch("f1", T(1), true, ["j1"])];
    expect(evaluateExpiry(fs, "j2")).toEqual({ decision: "expire", completeMisses: 3 });
    expect(evaluateExpiry(fs, "j1")).toEqual({ decision: "keep", reason: "seen_in_complete_fetch", completeMisses: 2 });
  });

  it("an incomplete fetch breaks the streak and shields the job, however old the misses", () => {
    const fs = [fetch("f4", T(4), false), fetch("f3", T(3), true), fetch("f2", T(2), true), fetch("f1", T(1), true)];
    expect(evaluateExpiry(fs, "j9")).toEqual({ decision: "keep", reason: "shielded_by_incomplete_fetch", completeMisses: 0 });
    // the three complete misses behind the incomplete fetch do not count
    expect(consecutiveCompleteMisses(fs, "j9")).toEqual({ misses: 0, shielded: true, seen: false });
  });

  it("fewer than N complete misses keeps the job", () => {
    const fs = [fetch("f2", T(2), true), fetch("f1", T(1), true)];
    expect(evaluateExpiry(fs, "j9")).toEqual({ decision: "keep", reason: "insufficient_complete_streak", completeMisses: 2 });
  });

  it("order does not matter: fetches are sorted newest-first before counting", () => {
    const fs = [fetch("f1", T(1), true, ["j1"]), fetch("f3", T(3), true), fetch("f2", T(2), true)];
    expect(evaluateExpiry(fs, "j1")).toEqual({ decision: "keep", reason: "seen_in_complete_fetch", completeMisses: 2 });
    expect(evaluateExpiry(fs, "j2")).toEqual({ decision: "expire", completeMisses: 3 });
  });

  it("a zero-job complete fetch (source reported total 0) counts as a miss for every job of the board", () => {
    const fs = [fetch("f3", T(3), true), fetch("f2", T(2), true), fetch("f1", T(1), true)];
    expect(evaluateExpiry(fs, "j1")).toEqual({ decision: "expire", completeMisses: 3 });
  });

  it("repost model: active key = refresh, expired key = repost, unknown key = new", () => {
    expect(classifyArrival("j1", new Set(["j1"]), new Set())).toBe("refresh");
    expect(classifyArrival("j1", new Set(), new Set(["j1"]))).toBe("repost");
    expect(classifyArrival("j1", new Set(), new Set())).toBe("new");
    // active wins over a stale expired record
    expect(classifyArrival("j1", new Set(["j1"]), new Set(["j1"]))).toBe("refresh");
  });
});
