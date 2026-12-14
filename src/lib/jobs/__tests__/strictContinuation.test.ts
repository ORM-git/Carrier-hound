import { describe, expect, it } from "vitest";
import { strictContinuationCovers, strictContinuationWindow } from "../strictContinuation";

/**
 * The rule these pin, from the live failure it exists to stop (deployed 0cc2834, category=engineering): the strict
 * pool is the newest 1,000 matching rows, and page 41 used to relax the category instead of asking for the 1,001st
 * engineering row. The pool's oldest row was 11 Dec; engineering older than that had never been served.
 */
describe("strict continuation past the pool", () => {
  it("a page inside the pool is read from the pool, not from a continuation", () => {
    expect(strictContinuationWindow({ from: 0, to: 24, composed: 1000 })).toBeNull();
    expect(strictContinuationWindow({ from: 975, to: 999, composed: 1000 })).toBeNull();
  });

  it("the first page past the pool reads from the start of the segment, with one probe row", () => {
    // page 41 of a 1,000-row pool: rows 1,000..1,024 are needed, none of them served yet.
    expect(strictContinuationWindow({ from: 1000, to: 1024, composed: 1000 })).toEqual({ from: 0, take: 26, need: 25 });
  });

  it("a deeper page advances inside the segment instead of re-reading it", () => {
    // page 42: the first 25 segment rows are already served, so the read starts after them.
    expect(strictContinuationWindow({ from: 1025, to: 1049, composed: 1000 })).toEqual({ from: 25, take: 26, need: 25 });
    // page 50 is still anchored on the pool's oldest row, never on an offset into the pool itself.
    expect(strictContinuationWindow({ from: 1225, to: 1249, composed: 1000 })).toEqual({ from: 225, take: 26, need: 25 });
  });

  it("a page that straddles the end of the pool reads only the part past it", () => {
    // A pool of 10 rows and a page that wants rows 5..29: 5 come from the pool, 20 from the segment.
    expect(strictContinuationWindow({ from: 5, to: 29, composed: 10 })).toEqual({ from: 0, take: 21, need: 20 });
  });

  it("an empty pool has no anchor, so there is nothing to continue", () => {
    expect(strictContinuationWindow({ from: 0, to: 24, composed: 0 })).toBeNull();
  });

  it("a full strict read covers the page; a short one is the proof the filters are finished", () => {
    expect(strictContinuationCovers(25, 25)).toBe(true);
    expect(strictContinuationCovers(26, 25)).toBe(true);
    expect(strictContinuationCovers(24, 25)).toBe(false);
    expect(strictContinuationCovers(0, 25)).toBe(false);
  });
});
