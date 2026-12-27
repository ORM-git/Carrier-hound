import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schedulePoolFallback } from "@/lib/jobs/schedulePoolFallback";

describe("schedulePoolFallback", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("doesn't start when strict settles before the delay", async () => {
    const read = vi.fn(async () => "plain");
    const hedge = schedulePoolFallback(900, read);
    await vi.advanceTimersByTimeAsync(899);
    expect(read).not.toHaveBeenCalled();
    hedge.cancel();
    await vi.advanceTimersByTimeAsync(2);
    expect(read).not.toHaveBeenCalled();
  });

  it("starts one read at 900ms and reuses it when strict times out", async () => {
    const read = vi.fn(async () => "plain");
    const hedge = schedulePoolFallback(900, read);
    await vi.advanceTimersByTimeAsync(900);
    expect(read).toHaveBeenCalledTimes(1);
    expect(await hedge.take()).toBe("plain");
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("aborts an in-flight speculative read when strict wins", async () => {
    let signal: AbortSignal | undefined;
    const read = vi.fn((s: AbortSignal) => new Promise<string>((_resolve, reject) => {
      signal = s;
      s.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
    }));
    const hedge = schedulePoolFallback(900, read);
    await vi.advanceTimersByTimeAsync(900);
    expect(signal?.aborted).toBe(false);
    hedge.cancel();
    expect(signal?.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
  });

  it("does not wait for the hedge timer when strict times out early", async () => {
    const read = vi.fn(async () => "plain");
    const hedge = schedulePoolFallback(900, read);
    expect(await hedge.take()).toBe("plain");
    await vi.advanceTimersByTimeAsync(900);
    expect(read).toHaveBeenCalledTimes(1);
  });
});
