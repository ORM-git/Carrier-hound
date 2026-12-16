import { afterEach, describe, expect, it, vi } from "vitest";
import { startBootDeadline } from "../bootDeadline";

afterEach(() => { vi.useRealTimers(); });

describe("the boot cannot stay quiet forever", () => {
  it("admits the wait once the boot passes the quiet window", () => {
    vi.useFakeTimers();
    const onQuiet = vi.fn();
    startBootDeadline(8000, 60000, onQuiet);
    vi.advanceTimersByTime(7999);
    expect(onQuiet).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onQuiet).toHaveBeenCalledTimes(1);
  });

  it("aborts the boot's requests when the boot passes the abort window", () => {
    vi.useFakeTimers();
    const { signal } = startBootDeadline(8000, 60000, () => {});
    expect(signal.aborted).toBe(false);
    vi.advanceTimersByTime(59999);
    expect(signal.aborted).toBe(false);
    vi.advanceTimersByTime(1);
    expect(signal.aborted).toBe(true);
  });

  it("says nothing and aborts nothing once the globe is up", () => {
    vi.useFakeTimers();
    const onQuiet = vi.fn();
    const { signal, stop } = startBootDeadline(8000, 60000, onQuiet);
    vi.advanceTimersByTime(4000);
    stop();
    vi.advanceTimersByTime(120000);
    expect(onQuiet).not.toHaveBeenCalled();
    expect(signal.aborted).toBe(false);
  });
});
