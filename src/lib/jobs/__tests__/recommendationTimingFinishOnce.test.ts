import { afterEach, describe, expect, it, vi } from "vitest";
import { recommendationTiming } from "@/lib/jobs/recommendationTiming";

// The deadline path finishes the timing entry while the handler is still running. If the handler later settles
// and finishes again, one request would log two finishes with different statuses, and the timing entry would
// stop being a reliable "this request ended" signal.

afterEach(() => { vi.restoreAllMocks(); });

describe("recommendationTiming.finish", () => {
  it("emits one finish per request even when called twice", () => {
    const spy = vi.spyOn(console, "log").mockImplementation(() => {});
    const timing = recommendationTiming(null);
    timing.finish(200);
    timing.finish(500);
    const finishes = spy.mock.calls
      .map(([line]) => {
        try { return JSON.parse(String(line)); } catch { return null; }
      })
      .filter((row) => row?.msg === "recommended_request_timing" && row.event === "finish");
    expect(finishes).toHaveLength(1);
    expect(finishes[0].status).toBe(200);
  });
});
