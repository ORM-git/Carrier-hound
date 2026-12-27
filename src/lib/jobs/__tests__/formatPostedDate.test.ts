import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { formatPostedDate } from "../formatPostedDate";

describe("formatPostedDate", () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date("2026-12-03T12:00:00Z")); });
  afterEach(() => vi.useRealTimers());
  const ago = (h: number) => new Date(Date.parse("2026-12-03T12:00:00Z") - h * 3600_000).toISOString();

  it("labels missing and invalid dates 'Recently'", () => {
    expect(formatPostedDate(null)).toBe("Recently");
    expect(formatPostedDate(undefined)).toBe("Recently");
    expect(formatPostedDate("")).toBe("Recently");
  });
  it("uses hours under a day, then Yesterday, then days under 30", () => {
    expect(formatPostedDate(ago(0))).toBe("Just now");
    expect(formatPostedDate(ago(5))).toBe("5h ago");
    expect(formatPostedDate(ago(23))).toBe("23h ago");
    expect(formatPostedDate(ago(24))).toBe("Yesterday");
    expect(formatPostedDate(ago(24 * 7))).toBe("7d ago");
    expect(formatPostedDate(ago(24 * 29))).toBe("29d ago");
  });
  it("falls back to a short date from 30 days", () => {
    expect(formatPostedDate(ago(24 * 40))).toMatch(/^[A-Z][a-z]{2} \d{1,2}$/);
  });
  it("carries the year on a posting from an earlier year", () => {
    // The oldest row in the 23 Dec 2026 corpus sample: posted 2018-06-28 and still listed by its board.
    expect(formatPostedDate("2018-06-28T12:00:00Z")).toBe("Jun 2018");
    // One day before the year line, a year back. Midday instants throughout: 12:00Z is the same calendar date in
    // every offset this suite runs under, so the year is not a timezone accident.
    expect(formatPostedDate("2025-12-31T12:00:00Z")).toBe("Dec 2025");
  });
  it("keeps the bare day and month inside the current year", () => {
    expect(formatPostedDate("2026-10-24T12:00:00Z")).toBe("Oct 24");
    expect(formatPostedDate("2026-01-05T12:00:00Z")).toBe("Jan 5");
  });
  it("puts the year on a 36-day-old December post read from the new year", () => {
    vi.setSystemTime(new Date("2026-01-10T12:00:00Z"));
    expect(formatPostedDate("2025-12-05T12:00:00Z")).toBe("Dec 2025");
    // Under 30 days it is still a day count, whichever year it was posted in.
    expect(formatPostedDate("2025-12-21T12:00:00Z")).toBe("20d ago");
  });
});
