import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// The browser Supabase client is replaced per test: the query builder must never resolve, so the
// only way out of an attempt is the 10s timer.
const signals: AbortSignal[] = [];
let queryCount = 0;

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: {
      getSession: async () => ({ data: { session: { user: { id: "user-1" } } } }),
      getUser: async () => ({ data: { user: { id: "user-1" } } }),
    },
    from: () => {
      queryCount++;
      const builder: any = {
        select: () => builder,
        eq: () => builder,
        order: () => builder,
        limit: () => builder,
        abortSignal: (signal: AbortSignal) => {
          signals.push(signal);
          return builder;
        },
        maybeSingle: () => new Promise(() => {}),
      };
      return builder;
    },
  }),
}));

import { getProAccessStatus, invalidateProAccessCache } from "../subscription";

describe("billing read: a timed-out attempt is cancelled, and an unknown answer is not re-paid", () => {
  beforeEach(() => {
    signals.length = 0;
    queryCount = 0;
    invalidateProAccessCache();
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("aborts each timed-out query instead of leaving it running", async () => {
    const pending = getProAccessStatus("user-1");
    await vi.advanceTimersByTimeAsync(40_000);
    const status = await pending;
    expect(status.status).toBe("unknown");
    expect(status.isDefinitive).toBe(false);
    expect(signals).toHaveLength(3);
    expect(signals.every((s) => s.aborted)).toBe(true);
    expect(queryCount).toBe(3);
  });

  it("a second read inside the window returns unknown without a new query", async () => {
    const first = getProAccessStatus("user-1");
    await vi.advanceTimersByTimeAsync(40_000);
    await first;
    expect(queryCount).toBe(3);
    const second = await getProAccessStatus("user-1");
    expect(second.status).toBe("unknown");
    expect(second.isDefinitive).toBe(false);
    expect(queryCount).toBe(3);
  });

  it("a Retry invalidates first, so a deliberate press always re-queries", async () => {
    const first = getProAccessStatus("user-1");
    await vi.advanceTimersByTimeAsync(40_000);
    await first;
    expect(queryCount).toBe(3);
    // The Retry button calls this before bumping its nonce.
    invalidateProAccessCache();
    const retry = getProAccessStatus("user-1");
    await vi.advanceTimersByTimeAsync(40_000);
    const status = await retry;
    expect(status.status).toBe("unknown");
    expect(queryCount).toBe(6);
  });
});
