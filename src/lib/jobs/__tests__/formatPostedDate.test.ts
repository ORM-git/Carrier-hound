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
});
