/**
 * "The tour is in progress": one state, one writer, one clearer, one reader (owner, 15 Dec).
 *
 * The feed's seven-card window hangs off this answer, and so does the single open card the reader keeps afterwards, so
 * every state that is not honestly "in progress" has to answer false. Each case below is one that happens.
 */
import { describe, expect, it } from "vitest";
import { OPEN_ROWS_PER_CATEGORY } from "@/lib/jobs/openRows";
import {
  DEMO_OPEN_CARD_COUNT,
  DEMO_TOUR_MS,
  DEMO_TOUR_STARTED_KEY,
  demoTourStateFromMetadata,
  isDemoTourLive,
  isDemoWindowOpen,
} from "../demoWindow";

const START = "2026-12-15T07:00:00.000Z";
const START_MS = Date.parse(START);

describe("isDemoTourLive", () => {
  it("is true inside the token's fifteen minutes", () => {
    expect(isDemoTourLive({ startedAt: START, now: START_MS + 1000 })).toBe(true);
    expect(isDemoTourLive({ startedAt: START, now: START_MS + DEMO_TOUR_MS - 1 })).toBe(true);
  });

  it("is false once the fifteen minutes are up, finished or not", () => {
    // The rows the tour showed cannot be read any more at that point, so the tour is over by definition.
    expect(isDemoTourLive({ startedAt: START, now: START_MS + DEMO_TOUR_MS })).toBe(false);
    expect(isDemoTourLive({ startedAt: START, now: START_MS + DEMO_TOUR_MS * 10 })).toBe(false);
  });

  it("is false once the post-onboarding stamp says the reader finished", () => {
    // The return state is one open card for good, so a finished tour never reopens a seven-card window.
    expect(
      isDemoTourLive({ startedAt: START, finishedAt: "2026-12-15T07:02:00.000Z", now: START_MS + 120_000 })
    ).toBe(false);
    // The same instant as the start still counts as finished: the writer stamps after the start, never before.
    expect(isDemoTourLive({ startedAt: START, finishedAt: START, now: START_MS + 1000 })).toBe(false);
  });

  it("is false for a start in the future", () => {
    // A clock we cannot trust is not evidence of a tour; it must not open seven cards.
    expect(isDemoTourLive({ startedAt: "2026-12-15T09:00:00.000Z", now: START_MS })).toBe(false);
  });

  it("is false when no state was ever recorded", () => {
    // A missing state falls back to the single open card every reader who is not in a tour sees.
    expect(isDemoTourLive({})).toBe(false);
    expect(isDemoTourLive({ startedAt: null, finishedAt: null })).toBe(false);
    expect(isDemoTourLive({ startedAt: "not a date" })).toBe(false);
  });

  it("ignores a finished stamp that predates the start", () => {
    // Only a finish AFTER this tour started can end it. Anything else is a stale key, not a finished tour.
    expect(
      isDemoTourLive({ startedAt: START, finishedAt: "2026-12-14T07:00:00.000Z", now: START_MS + 1000 })
    ).toBe(true);
  });
});

describe("demoTourStateFromMetadata", () => {
  it("reads the two keys the writer and the clearer own, and nothing else", () => {
    expect(
      demoTourStateFromMetadata({
        [DEMO_TOUR_STARTED_KEY]: START,
        post_onboarding_demo_at: "2026-12-15T07:02:00.000Z",
        unrelated: "ignored",
      })
    ).toEqual({ startedAt: START, finishedAt: "2026-12-15T07:02:00.000Z", dummyFinishedAt: null });
  });

  it("treats a cleared key and a missing object as no state at all", () => {
    // The clearer writes null, not a deletion, so null has to read as absent.
    expect(demoTourStateFromMetadata({ [DEMO_TOUR_STARTED_KEY]: null })).toEqual({
      startedAt: null,
      finishedAt: null,
      dummyFinishedAt: null,
    });
    expect(demoTourStateFromMetadata(null)).toEqual({ startedAt: null, finishedAt: null, dummyFinishedAt: null });
  });
});

describe("the window", () => {
  it("opens the first five positions and nothing after them", () => {
    // Owner, 18 Dec: "Jo catagory pick karega uska 5 jobs okk" - five open, the rest masked, on the demo as on the
    // feed. The count is no longer this file's own: it comes from the one predicate the feed routes share.
    expect(DEMO_OPEN_CARD_COUNT).toBe(5);
    expect(DEMO_OPEN_CARD_COUNT).toBe(OPEN_ROWS_PER_CATEGORY);
    expect(Array.from({ length: 10 }, (_, i) => isDemoWindowOpen(i))).toEqual([
      true, true, true, true, true, false, false, false, false, false,
    ]);
  });

  it("takes the count from the caller, so a token can open every row or a single one", () => {
    expect(isDemoWindowOpen(9, 10)).toBe(true);
    expect(isDemoWindowOpen(0, 1)).toBe(true);
    expect(isDemoWindowOpen(1, 1)).toBe(false);
  });

  it("a count of 0 masks every row the session names", () => {
    // The helper's floor, not a rule about the guest: a session that opens nothing opens nothing at index 0 included.
    // The guest's own boundary is three from the top (DEMO_GUEST_OPEN_IDS), so this case is what a read falls back to
    // when a token carries no window at all.
    for (const index of [0, 1, 2, 3, 4, 9]) {
      expect(isDemoWindowOpen(index, 0)).toBe(false);
    }
  });
});
