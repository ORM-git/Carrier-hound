import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { withStallGuardRetry, FEED_STALL_TIMEOUT_MS, FEED_STALL_RETRIES } from "../stallGuard";

/** A run that only settles when its signal aborts, the way a hung fetch behaves. */
function stallUntilAborted(signal: AbortSignal) {
  return new Promise<string>((_resolve, reject) => {
    signal.addEventListener("abort", () => reject(new Error("stall")), { once: true });
  });
}

describe("withStallGuardRetry", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("keeps a slow-but-answering first page instead of turning it into an error", async () => {
    // Owner report 9 Dec: a cold first page answered in 15.3s and the old 14s budget showed
    // "Couldn't load jobs". The budget must sit above the worst cold start we have measured.
    expect(FEED_STALL_TIMEOUT_MS).toBeGreaterThanOrEqual(30000);
    const result = await withStallGuardRetry(undefined, () => Promise.resolve("slow but fine"));
    expect(result).toBe("slow but fine");
  });

  it("retries a stalled attempt once and lets the second answer land", async () => {
    const counter = { attempts: 0 };
    const pending = withStallGuardRetry(undefined, (signal) => {
      counter.attempts += 1;
      if (counter.attempts === 1) return stallUntilAborted(signal);
      return Promise.resolve("second answer");
    });
    await vi.advanceTimersByTimeAsync(FEED_STALL_TIMEOUT_MS);
    await expect(pending).resolves.toBe("second answer");
    expect(counter.attempts).toBe(2);
  });

  it("gives up after the bounded retry and never loops", async () => {
    const counter = { attempts: 0 };
    const pending = withStallGuardRetry(undefined, (signal) => {
      counter.attempts += 1;
      return stallUntilAborted(signal);
    });
    const assertion = expect(pending).rejects.toThrow("stall");
    await vi.advanceTimersByTimeAsync(FEED_STALL_TIMEOUT_MS * 3);
    await assertion;
    expect(counter.attempts).toBe(1 + FEED_STALL_RETRIES);
  });

  it("never retries a parent abort: that is the caller changing its mind", async () => {
    const parent = new AbortController();
    const counter = { attempts: 0 };
    const pending = withStallGuardRetry(parent.signal, (signal) => {
      counter.attempts += 1;
      return new Promise<string>((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(new Error("parent")), { once: true });
      });
    });
    parent.abort("query changed");
    await expect(pending).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(FEED_STALL_TIMEOUT_MS * 2);
    expect(counter.attempts).toBe(1);
  });
});
