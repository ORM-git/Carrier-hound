import { describe, expect, it } from "vitest";
import { DEMO_WINDOW_OPEN_CARDS, demoOpenCardCount, isCardOpenInDemoWindow } from "../demoWindow";

// Owner, 15 Dec: while the demo runs the feed shows the top six or seven cards fully open, not one and not all ten.
describe("the demo window", () => {
  it("opens seven of the demo's ten while the tour runs", () => {
    expect(DEMO_WINDOW_OPEN_CARDS).toBe(7);
    expect(demoOpenCardCount("tour", 10)).toBe(7);
    expect(isCardOpenInDemoWindow("tour", 0, 10)).toBe(true);
    expect(isCardOpenInDemoWindow("tour", 6, 10)).toBe(true);
    expect(isCardOpenInDemoWindow("tour", 7, 10)).toBe(false);
    expect(isCardOpenInDemoWindow("tour", 9, 10)).toBe(false);
  });

  it("never claims a card that has no row behind it", () => {
    // A demo that came back with three rows opens three: the count is a ceiling, not a promise.
    expect(demoOpenCardCount("tour", 3)).toBe(3);
    expect(isCardOpenInDemoWindow("tour", 2, 3)).toBe(true);
    expect(isCardOpenInDemoWindow("tour", 3, 3)).toBe(false);
    expect(demoOpenCardCount("tour", 0)).toBe(0);
    expect(demoOpenCardCount("tour", null)).toBe(0);
    expect(demoOpenCardCount("tour", undefined)).toBe(0);
  });

  it("opens nothing when the window is closed - the return state is the payload's business, not a count", () => {
    expect(demoOpenCardCount("closed", 10)).toBe(0);
    expect(isCardOpenInDemoWindow("closed", 0, 10)).toBe(false);
  });

  it("refuses a nonsense index instead of opening the first card", () => {
    expect(isCardOpenInDemoWindow("tour", -1, 10)).toBe(false);
    expect(isCardOpenInDemoWindow("tour", Number.NaN, 10)).toBe(false);
  });
});
