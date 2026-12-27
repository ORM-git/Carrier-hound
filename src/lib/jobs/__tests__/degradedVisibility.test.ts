import { describe, expect, it } from "vitest";
import { showsDegradedFeedState } from "../degradedVisibility";

describe("showsDegradedFeedState", () => {
  it("replaces the list on the recommended tab when the feed is degraded", () => {
    expect(showsDegradedFeedState("recommended", true)).toBe(true);
  });

  it("never blanks the tracker-backed tabs (owner report 9 Dec: Applied 1 + Couldn't load jobs)", () => {
    for (const tab of ["saved", "liked", "applied"]) {
      expect(showsDegradedFeedState(tab, true)).toBe(false);
    }
  });

  it("renders the list on every tab when the feed is healthy", () => {
    for (const tab of ["recommended", "saved", "liked", "applied"]) {
      expect(showsDegradedFeedState(tab, false)).toBe(false);
    }
  });
});
