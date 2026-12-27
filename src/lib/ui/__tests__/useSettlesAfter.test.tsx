// @vitest-environment jsdom
// Owner bar, 14 Dec: no surface may sit in a loading state indefinitely. This pins the mechanism every settle
// bound uses: while the read is in flight the flag stays false, and it turns true only after the bound.
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useSettlesAfter } from "@/lib/ui/useSettlesAfter";

afterEach(() => {
  vi.useRealTimers();
});

describe("useSettlesAfter", () => {
  it("stays unsettled while the read is still inside its bound", () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useSettlesAfter(true, 4000));
    act(() => {
      vi.advanceTimersByTime(3999);
    });
    expect(result.current).toBe(false);
  });

  it("settles once the bound has passed", () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useSettlesAfter(true, 4000));
    act(() => {
      vi.advanceTimersByTime(4001);
    });
    expect(result.current).toBe(true);
  });

  it("is unsettled when the read is not in flight at all", () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useSettlesAfter(false, 4000));
    act(() => {
      vi.advanceTimersByTime(10000);
    });
    expect(result.current).toBe(false);
  });

  it("resets when the read stops, so a fresh check starts its own bound", () => {
    vi.useFakeTimers();
    const { result, rerender } = renderHook(({ active }) => useSettlesAfter(active, 4000), {
      initialProps: { active: true },
    });
    act(() => {
      vi.advanceTimersByTime(4001);
    });
    expect(result.current).toBe(true);
    rerender({ active: false });
    expect(result.current).toBe(false);
  });
});
