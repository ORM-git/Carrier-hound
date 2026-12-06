import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { withStallGuard, FEED_STALL_TIMEOUT_MS } from "../stallGuard";

describe("withStallGuard", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("aborts after the timeout so a hung fetch stops waiting", () => {
    const stall = withStallGuard(undefined);
    expect(stall.signal.aborted).toBe(false);
    vi.advanceTimersByTime(FEED_STALL_TIMEOUT_MS - 1);
    expect(stall.signal.aborted).toBe(false);
    vi.advanceTimersByTime(1);
    expect(stall.signal.aborted).toBe(true);
    stall.clear();
  });

  it("clear() before the timeout keeps the signal un-aborted", () => {
    const stall = withStallGuard(undefined);
    stall.clear();
    vi.advanceTimersByTime(FEED_STALL_TIMEOUT_MS * 2);
    expect(stall.signal.aborted).toBe(false);
  });

  it("passes a parent abort through immediately", () => {
    const parent = new AbortController();
    const stall = withStallGuard(parent.signal);
    parent.abort("query changed");
    expect(stall.signal.aborted).toBe(true);
    expect(stall.signal.reason).toBe("query changed");
    stall.clear();
  });

  it("respects a parent signal that is already aborted", () => {
    const parent = new AbortController();
    parent.abort("stale");
    const stall = withStallGuard(parent.signal);
    expect(stall.signal.aborted).toBe(true);
    stall.clear();
  });

  it("does not abort the parent when the guard fires", () => {
    const parent = new AbortController();
    const stall = withStallGuard(parent.signal);
    vi.advanceTimersByTime(FEED_STALL_TIMEOUT_MS);
    expect(stall.signal.aborted).toBe(true);
    expect(parent.signal.aborted).toBe(false);
  });
});
