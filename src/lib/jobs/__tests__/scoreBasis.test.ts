import { describe, expect, it } from "vitest";
import { scoreBasisFor, scoreIsComputed } from "@/lib/jobs/scoreBasis";
import { scoreBasisOf } from "@/lib/jobs/scoreBasis";

/**
 * Owner, 13 Dec: the card never prints 0, so the wire has to say which kind of nothing a row carries - a real
 * calculation that came out zero, or no calculation at all.
 */
describe("what a row's score is", () => {
  it("names a real score", () => {
    expect(scoreBasisOf(74)).toBe("computed");
    expect(scoreBasisOf(0.01)).toBe("computed");
  });

  it("names a calculation that came out exactly zero", () => {
    expect(scoreBasisOf(0)).toBe("computed-zero");
  });

  it("names a row nobody scored", () => {
    expect(scoreBasisOf(null)).toBe("not-computed");
    expect(scoreBasisOf(undefined)).toBe("not-computed");
    expect(scoreBasisOf(Number.NaN)).toBe("not-computed");
  });
});

// A row scored over no posting text: the number is real and still ranks, but it must not print. Measured on the same
// row, 77 blind against 89 with its text - a blind row reads HIGHER, because the part it cannot evaluate is dropped and
// the rest re-weights upward, so the printed number promises a match the detail withdraws on open.
describe("a row scored without its text is text-missing, and that is one cause only", () => {
  it("a computed score over a row with text stays computed", () => {
    expect(scoreBasisFor(77, { description: "We need React." })).toBe("computed");
  });

  it("a computed score over a row with no text is text-missing", () => {
    expect(scoreBasisFor(77, { description: "" })).toBe("text-missing");
    expect(scoreBasisFor(35, { description: "   " })).toBe("text-missing");
    expect(scoreBasisFor(77, {})).toBe("text-missing");
  });

  it("a row nobody scored stays not-computed, text or no text", () => {
    expect(scoreBasisFor(null, { description: "We need React." })).toBe("not-computed");
    expect(scoreBasisFor(null, { description: "" })).toBe("not-computed");
  });

  it("a zero over a row with text is a real answer, not text-missing", () => {
    expect(scoreBasisFor(0, { description: "We need React." })).toBe("computed-zero");
  });

  it("text-missing never prints a number, and the two that do still do", () => {
    expect(scoreIsComputed(77, "text-missing")).toBe(false);
    expect(scoreIsComputed(35, "text-missing")).toBe(false);
    expect(scoreIsComputed(77, "computed")).toBe(true);
    expect(scoreIsComputed(0, "computed-zero")).toBe(true);
    expect(scoreIsComputed(77, "not-computed")).toBe(false);
  });
});
