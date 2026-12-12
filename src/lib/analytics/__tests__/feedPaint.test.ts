// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  FEED_PAINT_FALLBACK_MS,
  FIRST_FEED_CARD_EVENT,
  isFeedRoute,
  isFirstFeedCardPainted,
  markFirstFeedCardPainted,
  resetFeedPaintForTesting,
  whenFeedPainted,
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

  it("runs immediately off the feed, and once a card has painted", () => {
    const offFeed = vi.fn();
    whenFeedPainted("/pricing", offFeed);
    expect(offFeed).toHaveBeenCalledTimes(1);

    markFirstFeedCardPainted();
    const onFeedAfterPaint = vi.fn();
    whenFeedPainted("/jobs", onFeedAfterPaint);
    expect(onFeedAfterPaint).toHaveBeenCalledTimes(1);
  });

  it("holds a feed callback until the first card paints", () => {
    const cb = vi.fn();
    whenFeedPainted("/jobs", cb);
    expect(cb).not.toHaveBeenCalled();

    markFirstFeedCardPainted();
    expect(cb).toHaveBeenCalledTimes(1);
    expect(isFirstFeedCardPainted()).toBe(true);
  });

  it("releases the callback after the fallback window when no card ever paints", () => {
    vi.useFakeTimers();
    const cb = vi.fn();
    whenFeedPainted("/jobs", cb);
    expect(cb).not.toHaveBeenCalled();

    vi.advanceTimersByTime(FEED_PAINT_FALLBACK_MS - 1);
    expect(cb).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(cb).toHaveBeenCalledTimes(1);
  });

  it("cancels a held callback and paints only once", () => {
    const cb = vi.fn();
    const cancel = whenFeedPainted("/jobs", cb);
    cancel();
    markFirstFeedCardPainted();
    expect(cb).not.toHaveBeenCalled();

    const after = vi.fn();
    window.addEventListener(FIRST_FEED_CARD_EVENT, after);
    markFirstFeedCardPainted();
    window.removeEventListener(FIRST_FEED_CARD_EVENT, after);
    expect(after).not.toHaveBeenCalled();
  });
});
