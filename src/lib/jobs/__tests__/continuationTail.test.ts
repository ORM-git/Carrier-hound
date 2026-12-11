// The bottom of the feed: a failed continuation must always be recoverable, and the end-of-list line must never
// sit next to a Retry. Today the failure path leaves hasNextPage alone, so the two agree in practice; these pin the
// rule so a change to that path cannot strand a reader with rows on screen and no way forward.
import { describe, expect, it } from "vitest";
import { continuationTailVisible, endOfListVisible } from "@/lib/jobs/continuationTail";

describe("the continuation tail", () => {
  it("shows the failure line and Retry even when the list says it cannot continue", () => {
    expect(continuationTailVisible({ canLoadMore: false, loadMoreError: true })).toBe(true);
  });

  it("keeps the tail for a list that can continue", () => {
    expect(continuationTailVisible({ canLoadMore: true, loadMoreError: false })).toBe(true);
    expect(continuationTailVisible({ canLoadMore: true, loadMoreError: true })).toBe(true);
  });

  it("hides the tail when the list ended cleanly", () => {
    expect(continuationTailVisible({ canLoadMore: false, loadMoreError: false })).toBe(false);
  });

  it("never claims the end of the list next to a Retry", () => {
    expect(endOfListVisible({ canLoadMore: false, loadMoreError: true })).toBe(false);
    expect(endOfListVisible({ canLoadMore: false, loadMoreError: false })).toBe(true);
    expect(endOfListVisible({ canLoadMore: true, loadMoreError: false })).toBe(false);
  });
});
