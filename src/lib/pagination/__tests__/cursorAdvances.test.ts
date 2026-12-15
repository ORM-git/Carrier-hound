import { describe, it, expect } from "vitest";
import { cursorAdvances } from "../feedTailCursor";

// Owner, 15 Dec: a page never hands back a cursor that does not move. Measured live on an exhausted filter set: pages
// two to four served 0 new rows while hasNextPage stayed true and the cursors alternated. The walk is a keyset walk, so
// "forward" means strictly older, or the same timestamp with a smaller id; the null-posted segment walks by id alone.
describe("cursorAdvances", () => {
  const at = "2026-12-01T00:00:00.000Z";
  const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  it("advances strictly downward by timestamp, then by id within one timestamp", () => {
    expect(cursorAdvances({ at, id: id(5) }, { at: "2026-11-30T00:00:00.000Z", id: id(9) })).toBe(true);
    expect(cursorAdvances({ at, id: id(5) }, { at, id: id(4) })).toBe(true);
    expect(cursorAdvances({ at, id: id(5) }, { at, id: id(6) })).toBe(false);
    expect(cursorAdvances({ at, id: id(5) }, { at, id: id(5) })).toBe(false);
    expect(cursorAdvances({ at, id: id(5) }, { at: "2026-12-02T00:00:00.000Z", id: id(1) })).toBe(false);
  });
  it("treats the null-posted segment as its own walk by id, and never walks back into dated rows", () => {
    expect(cursorAdvances({ at: null, id: id(5) }, { at: null, id: id(4) })).toBe(true);
    expect(cursorAdvances({ at: null, id: id(5) }, { at: null, id: id(5) })).toBe(false);
    expect(cursorAdvances({ at: null, id: id(5) }, { at, id: id(1) })).toBe(false);
    expect(cursorAdvances({ at, id: id(5) }, { at: null, id: id(1) })).toBe(true);
  });
});
