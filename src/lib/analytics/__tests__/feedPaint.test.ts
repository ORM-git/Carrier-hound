// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  FIRST_FEED_CARD_EVENT,
  isFeedRoute,
  isFirstFeedCardPainted,
  markFirstFeedCardPainted,
  resetFeedPaintForTesting,
} from "@/lib/analytics/feedPaint";

describe("feedPaint", () => {
  beforeEach(() => resetFeedPaintForTesting());
  afterEach(() => {
    vi.useRealTimers();
    resetFeedPaintForTesting();
  });

  it("knows which routes render the feed", () => {
    expect(isFeedRoute("/jobs")).toBe(true);
    expect(isFeedRoute("/jobs/abc-123")).toBe(true);
    expect(isFeedRoute("/job-search")).toBe(true);
    expect(isFeedRoute("/pricing")).toBe(false);
    expect(isFeedRoute(null)).toBe(false);
  });

  it("paints once, and only once", () => {
    const seen = vi.fn();
    window.addEventListener(FIRST_FEED_CARD_EVENT, seen);
    markFirstFeedCardPainted();
    markFirstFeedCardPainted();
    window.removeEventListener(FIRST_FEED_CARD_EVENT, seen);
    expect(seen).toHaveBeenCalledTimes(1);
    expect(isFirstFeedCardPainted()).toBe(true);
  });
});
