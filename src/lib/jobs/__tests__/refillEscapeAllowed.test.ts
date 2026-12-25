import { describe, expect, it } from "vitest";
import { nextRefillTarget, refillEscapeAllowed } from "@/lib/jobs/pagination";

// Row 48, 25 Dec 2026: on desktop, /jobs?sort=newest grew to 491 over nine bottom-scroll gestures and then added
// nothing, while "Load More Positions" sat on screen and one click took it to 554. The automatic path was refusing,
// not the server.
//
// The gate that refused it was built on 16 Dec for a good reason - scroll fires for programmatic moves, so a stationary
// reader must not be able to pull the feed - and it only accepted a real gesture (wheel, key, touchmove). A scrollbar
// drag is not one of those. The widening below adds the state a reader can actually be in: the sentinel is on screen
// and they moved the page themselves. These cells pin the widening AND the case the gate exists for, because a widening
// that is not tested where it matters is how the gate gets removed by accident later.

const escape = (over: Partial<{ gesture: boolean; sentinelVisible: boolean; readerScrolled: boolean }> = {}) =>
  refillEscapeAllowed({ gesture: false, sentinelVisible: false, readerScrolled: false, ...over });

describe("refillEscapeAllowed (row 48)", () => {
  it("opens for a real gesture, as it always did", () => {
    expect(escape({ gesture: true })).toBe(true);
    expect(escape({ gesture: true, sentinelVisible: false, readerScrolled: false })).toBe(true);
  });

  it("opens for a reader who scrolled to a sentinel they can see", () => {
    expect(escape({ sentinelVisible: true, readerScrolled: true })).toBe(true);
  });

  it("still refuses a stationary reader whose sentinel is on screen - the case the gate was built for", () => {
    // Our own anchor correction can bring the sentinel into view; that reader asked for nothing.
    expect(escape({ sentinelVisible: true, readerScrolled: false })).toBe(false);
  });

  it("still refuses when the sentinel is not on screen, however far the reader has scrolled", () => {
    expect(escape({ sentinelVisible: false, readerScrolled: true })).toBe(false);
    expect(escape({ sentinelVisible: false, readerScrolled: false })).toBe(false);
  });
});

describe("the state the widening newly allows, composed with the look-ahead bound", () => {
  // loaded well ahead of rendered: the look-ahead bound returns null, which is the deadlock the escape exists for.
  const deadlocked = {
    loaded: 6,
    reached: 1,
    hasNextPage: true,
    gesturePages: 0,
    cardlessPages: 0,
    ceiling: 10,
  };

  it("refuses while the reader has neither gestured nor scrolled to a visible sentinel", () => {
    expect(
      nextRefillTarget({
        ...deadlocked,
        gestureEscapeAllowed: escape({ sentinelVisible: true, readerScrolled: false }),
      }),
    ).toBeNull();
  });

  it("serves one page for a reader at a sentinel they can see, with no new card rendered since the last decision", () => {
    // This is the state the widening adds: readerScrolled true, sentinel visible, cardlessPages still 0.
    const allowed = escape({ sentinelVisible: true, readerScrolled: true });
    expect(allowed).toBe(true);
    expect(nextRefillTarget({ ...deadlocked, gestureEscapeAllowed: allowed })).toBe(deadlocked.loaded + 1);
  });

  it("still stops when the server says there is no next page, whatever the reader does", () => {
    expect(
      nextRefillTarget({ ...deadlocked, hasNextPage: false, gestureEscapeAllowed: escape({ sentinelVisible: true, readerScrolled: true }) }),
    ).toBeNull();
  });
});
