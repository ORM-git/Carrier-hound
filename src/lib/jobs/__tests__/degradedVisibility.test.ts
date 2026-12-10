import { describe, expect, it } from "vitest";
import { feedAnswerIsFailure, showsDegradedFeedState } from "../degradedVisibility";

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

describe("feedAnswerIsFailure", () => {
  it("treats a refused request with no rows as a failure, not an empty result", () => {
    // A 403 from /api/jobs/search or /api/jobs/recommended arrives as jobs: [] with error: "forbidden".
    expect(feedAnswerIsFailure({ jobs: [], error: "forbidden" })).toBe(true);
  });

  it("treats a degraded answer with no rows as a failure", () => {
    expect(feedAnswerIsFailure({ jobs: [], isDegraded: true, error: "degraded" })).toBe(true);
  });

  it("keeps a partial answer that still carried rows", () => {
    expect(feedAnswerIsFailure({ jobs: [{ id: "a" }], error: "degraded" })).toBe(false);
  });

  it("lets a real empty result stay empty", () => {
    expect(feedAnswerIsFailure({ jobs: [] })).toBe(false);
  });

  it("is false for a normal page", () => {
    expect(feedAnswerIsFailure({ jobs: [{ id: "a" }] })).toBe(false);
  });
});
