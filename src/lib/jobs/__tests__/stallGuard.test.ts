import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { withStallGuard, FEED_STALL_TIMEOUT_MS } from "../stallGuard";

describe("withStallGuard", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("aborts after the timeout so a hung fetch stops waiting", async () => {
    let seen: AbortSignal | null = null;
    const pending = withStallGuard(undefined, (signal) => {
      seen = signal;
      return new Promise<string>(() => {});
    });
    expect(seen!.aborted).toBe(false);
    vi.advanceTimersByTime(FEED_STALL_TIMEOUT_MS - 1);
    expect(seen!.aborted).toBe(false);
    vi.advanceTimersByTime(1);
    expect(seen!.aborted).toBe(true);
    pending.catch(() => {});
  });

  it("a run that finishes before the timeout keeps the signal un-aborted", async () => {
    let seen: AbortSignal | null = null;
    const result = await withStallGuard(undefined, (signal) => {
      seen = signal;
      return Promise.resolve("ok");
    });
    expect(result).toBe("ok");
    vi.advanceTimersByTime(FEED_STALL_TIMEOUT_MS * 2);
    expect(seen!.aborted).toBe(false);
  });

  it("passes a parent abort through immediately", async () => {
    const parent = new AbortController();
    let seen: AbortSignal | null = null;
    const pending = withStallGuard(parent.signal, (signal) => {
      seen = signal;
      return new Promise<string>(() => {});
    });
    parent.abort("query changed");
    expect(seen!.aborted).toBe(true);
    expect(seen!.reason).toBe("query changed");
    pending.catch(() => {});
  });

  it("respects a parent signal that is already aborted", async () => {
    const parent = new AbortController();
    parent.abort("stale");
    let seen: AbortSignal | null = null;
    const result = await withStallGuard(parent.signal, (signal) => {
      seen = signal;
      return Promise.resolve("done");
    });
    expect(result).toBe("done");
    expect(seen!.aborted).toBe(true);
  });

  it("does not abort the parent when the guard fires", async () => {
    const parent = new AbortController();
    let seen: AbortSignal | null = null;
    const pending = withStallGuard(parent.signal, (signal) => {
      seen = signal;
      return new Promise<string>(() => {});
    });
    vi.advanceTimersByTime(FEED_STALL_TIMEOUT_MS);
    expect(seen!.aborted).toBe(true);
    expect(parent.signal.aborted).toBe(false);
    pending.catch(() => {});
  });
});
