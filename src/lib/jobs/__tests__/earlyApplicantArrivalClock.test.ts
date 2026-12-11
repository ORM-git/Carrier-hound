import { describe, expect, it } from "vitest";
import { isEarlyApplicant } from "../service";

// Checklist row 10, 11 Dec 2026. The badge read posted_at, which the greenhouse adapter re-dates on every re-crawl,
// so the first page of the guest feed carried the pill on 75 of 75 cards while only 8 of those 75 had arrived inside
// 24 hours. It now reads first_seen_at, the clock the card's own age label shows, and never posted_at.
const hoursAgo = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();

describe("Early applicant reads the arrival clock, never posted_at", () => {
  it("badges a row that arrived two hours ago with no applicant count", () => {
    expect(isEarlyApplicant({ firstSeenAt: hoursAgo(2) })).toBe(true);
  });

  it("badges a row that arrived two hours ago with a low applicant count", () => {
    expect(isEarlyApplicant({ firstSeenAt: hoursAgo(2), applicantCount: 25 })).toBe(true);
  });

  it("does not badge a row that arrived two hours ago with a high applicant count", () => {
    expect(isEarlyApplicant({ firstSeenAt: hoursAgo(2), applicantCount: 1000 })).toBe(false);
  });

  it("does not badge a row that arrived eight hours ago with no applicant count", () => {
    expect(isEarlyApplicant({ firstSeenAt: hoursAgo(8) })).toBe(false);
  });

  it("does not badge a three-day-old arrival that carries a posted_at from an hour ago", () => {
    expect(isEarlyApplicant({ firstSeenAt: hoursAgo(72), postedAt: hoursAgo(1) })).toBe(false);
  });

  it("a row with no arrival falls back to the feed date, as it did before the arrival clock", () => {
    // Superseded rule: no arrival meant no badge, even with a fresh posted_at. That dropped the chip from cards whose
    // feed date is all they carry, and the card contract (a fresh post shows the chip) predates the arrival clock.
    // The rule now is arrival first, feed date as the fallback, in the badge and in the card's age label together.
    expect(isEarlyApplicant({ postedAt: hoursAgo(1) })).toBe(true);
    expect(isEarlyApplicant({ postedAt: hoursAgo(24 * 20) })).toBe(false);
  });

  it("does not badge a future posted_at that would otherwise read as brand new", () => {
    expect(isEarlyApplicant({ postedAt: hoursAgo(-450) })).toBe(false);
  });

  it("reads the snake_case column too, because the lean list maps it that way", () => {
    expect(isEarlyApplicant({ first_seen_at: hoursAgo(3) })).toBe(true);
  });
});
