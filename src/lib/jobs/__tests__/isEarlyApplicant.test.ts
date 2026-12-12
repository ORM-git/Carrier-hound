import { describe, it, expect } from "vitest";
import { isEarlyApplicant, EARLY_APPLICANT_ARRIVAL_HOURS } from "../service";

const hoursAgo = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();

describe("isEarlyApplicant: arrival clock only", () => {
  it("window is 24 hours on arrival", () => {
    expect(EARLY_APPLICANT_ARRIVAL_HOURS).toBe(24);
  });

  it("a genuinely new arrival earns the pill, with no posted_at at all", () => {
    expect(isEarlyApplicant({ firstSeenAt: hoursAgo(2) })).toBe(true);
  });

  it("an old arrival with a freshly re-dated posted_at does not: the greenhouse case", () => {
    // This is the card in the screenshot: arrived 15 days ago, re-crawled this morning, so posted_at is fresh and the
    // card's own age label says 15 days. posted_at must not be able to buy the pill.
    expect(isEarlyApplicant({ firstSeenAt: hoursAgo(15 * 24), postedAt: hoursAgo(2) })).toBe(false);
    expect(isEarlyApplicant({ firstSeenAt: hoursAgo(70 * 24), postedAt: hoursAgo(1) })).toBe(false);
  });

  it("posted_at changes nothing in either direction", () => {
    const arrival = hoursAgo(2);
    expect(isEarlyApplicant({ firstSeenAt: arrival })).toBe(
      isEarlyApplicant({ firstSeenAt: arrival, postedAt: hoursAgo(200) })
    );
    expect(isEarlyApplicant({ firstSeenAt: arrival, postedAt: null })).toBe(true);
    expect(isEarlyApplicant({ firstSeenAt: arrival, postedAt: "12 days ago" })).toBe(true);
  });

  it("a null or missing posted_at behaves like any other row", () => {
    const arrival = hoursAgo(30);
    expect(isEarlyApplicant({ firstSeenAt: arrival, postedAt: null })).toBe(false);
    expect(isEarlyApplicant({ firstSeenAt: arrival })).toBe(false);
  });

  it("holds the boundary at 24 hours of arrival", () => {
    expect(isEarlyApplicant({ firstSeenAt: hoursAgo(23.5) })).toBe(true);
    expect(isEarlyApplicant({ firstSeenAt: hoursAgo(24.5) })).toBe(false);
  });

  it("fails closed when there is no arrival at all", () => {
    expect(isEarlyApplicant({})).toBe(false);
    expect(isEarlyApplicant({ firstSeenAt: null })).toBe(false);
    expect(isEarlyApplicant({ firstSeenAt: "not a date" })).toBe(false);
    // A future arrival is clock skew, not freshness to celebrate, but getJobAgeInHours clamps it to 0 and the board
    // fails open on ambiguous rows, so it stays visible. Pinned so the choice is visible rather than accidental.
    expect(isEarlyApplicant({ firstSeenAt: hoursAgo(-3) })).toBe(true);
  });

  it("reads the snake_case column too, for rows that never went through the mapper", () => {
    expect(isEarlyApplicant({ first_seen_at: hoursAgo(3) })).toBe(true);
    expect(isEarlyApplicant({ first_seen_at: hoursAgo(72) })).toBe(false);
  });
});
