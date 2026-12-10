import { describe, expect, it } from "vitest";
import { showsTrackerDegradedState, trackerTabCount } from "@/lib/tracker/degradedTracker";

describe("tracker degraded state", () => {
  it("a failed read with nothing to show renders a retry on each tracker tab", () => {
    for (const tab of ["saved", "liked", "applied"]) {
      expect(showsTrackerDegradedState(tab, true, 0)).toBe(true);
    }
  });

  it("a genuine empty tracker keeps its empty state", () => {
    for (const tab of ["saved", "liked", "applied"]) {
      expect(showsTrackerDegradedState(tab, false, 0)).toBe(false);
    }
  });

  it("a degraded read that still has rows shows the rows, not a retry", () => {
    expect(showsTrackerDegradedState("applied", true, 3)).toBe(false);
  });

  it("the feed tab is never covered by the tracker state", () => {
    expect(showsTrackerDegradedState("recommended", true, 0)).toBe(false);
  });

  it("a degraded read claims no count, a healthy one claims its count", () => {
    expect(trackerTabCount(true, 0)).toBeNull();
    expect(trackerTabCount(true, 12)).toBeNull();
    expect(trackerTabCount(false, 0)).toBe(0);
    expect(trackerTabCount(false, 12)).toBe(12);
  });
});
