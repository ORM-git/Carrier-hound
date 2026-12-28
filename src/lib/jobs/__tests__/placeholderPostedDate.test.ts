// A placeholder that parses cleanly is still not a posting date (28 Dec 2026).
//
// keka sends Go's zero time and lever sends a default epoch where a date belongs (scripts/cleanup.ts:590-593 names both).
// Both are valid ISO instants, so the parse accepts them and stamps `explicit-offset`: nothing upstream can tell them
// from a real date. Production held 13 active rows at exactly 0001-01-01T00:00:00Z, all keka, and two genuine 2009
// requisitions from lever that must keep their dates.
//
// The floor is asserted through normalizeDate, the function that writes jobs.posted_at, not through a constant: a cell
// that reads EARLIEST_REAL_DATE_ISO back would pass on a floor nothing applies.
import { describe, expect, it } from "vitest";
import { normalizeDate } from "../../../../scripts/utils/sanitizer";

describe("a date before the floor is a placeholder, not a date", () => {
  it.each([
    ["Go's zero time, with a Z", "0001-01-01T00:00:00Z"],
    ["Go's zero time, date only", "0001-01-01"],
    ["the Unix epoch", "1970-01-01T00:00:00Z"],
    ["just below the floor", "1989-12-31T23:59:59Z"],
  ])("%s answers null", (_, input) => {
    expect(normalizeDate(input)).toBeNull();
  });

  it("keeps a genuinely old requisition", () => {
    // Production holds two real 2009 postings. A floor of MAX_USABLE_POSTED_DAYS (five years) would have dropped them,
    // which is why the floor is 1990 and not a rolling window.
    expect(normalizeDate("2009-06-01T00:00:00Z")).toBe("2009-06-01T00:00:00.000Z");
  });

  it("keeps the floor itself", () => {
    expect(normalizeDate("1990-01-01T00:00:00Z")).toBe("1990-01-01T00:00:00.000Z");
  });

  it("does not touch a real date", () => {
    expect(normalizeDate("2026-01-15T10:30:00Z")).toBe("2026-01-15T10:30:00.000Z");
    expect(normalizeDate("Jan 15, 2026 10:30 IST")).toBe("2026-01-15T05:00:00.000Z");
  });
});
