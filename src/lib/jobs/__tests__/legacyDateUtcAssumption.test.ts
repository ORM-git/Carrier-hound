// The legacy date parse must not answer an instant it cannot justify (row 435's general case, 28 Dec 2026).
//
// `parseLegacyDateInUtc` (scripts/utils/sanitizer.ts) is the last resort for a source date the contract does not
// recognise. It appends " UTC" to the string and lets V8 parse it, which asserts two things the code has no basis for:
// that the wall clock is UTC, and - for a string with no year - that the year is 2001. Measured on main ccf7de8f5,
// TZ=UTC, through normalizeDate (the function that writes jobs.posted_at):
//   "Jan 15, 2026 10:30 PST (Remote)" -> 2026-01-15T10:30:00.000Z   (PST discarded: 8 hours out, not 0)
//   "Jan 15"                          -> 2001-01-15T00:00:00.000Z   (a fabricated year)
// The cells are on normalizeDate, not on the helper, because that is the value the corpus gets.
import { describe, expect, it } from "vitest";
import { normalizeDate } from "../../../../scripts/utils/sanitizer";

describe("a zone before a trailing remark is still the zone the string names", () => {
  it("reads PST rather than discarding it", () => {
    // Asserted as the instant it is, not merely as "not 10:30Z": a cell that only says "not the wrong one" passes on a
    // dropped date, which is the other answer this fix could have taken.
    expect(normalizeDate("Jan 15, 2026 10:30 PST (Remote)")).toBe("2026-01-15T18:30:00.000Z");
  });

  it("reads it in square brackets too", () => {
    expect(normalizeDate("Jan 15, 2026 10:30 PST [onsite]")).toBe("2026-01-15T18:30:00.000Z");
  });
});

describe("a date with no year is not a date", () => {
  it("answers nothing rather than the year 2001", () => {
    expect(normalizeDate("Jan 15")).toBeNull();
  });

  it("still answers a month and day that carry a year", () => {
    // The rule must not swallow the date-only shapes the corpus already reads: these are the same shape plus a year.
    expect(normalizeDate("Jan 15, 2026")).toBe("2026-01-15T00:00:00.000Z");
    expect(normalizeDate("15 Jan 2026")).toBe("2026-01-15T00:00:00.000Z");
  });
});

describe("the shapes the fallback reads correctly are unchanged", () => {
  it.each([
    ["a US-style date", "01/15/2026", "2026-01-15T00:00:00.000Z"],
    ["a date with a trailing remark", "2026-01-15 (Approved)", "2026-01-15T00:00:00.000Z"],
    ["a month-name date with a stated zone", "Jan 15, 2026 10:30 IST", "2026-01-15T05:00:00.000Z"],
  ])("%s", (_, input, expected) => {
    expect(normalizeDate(input)).toBe(expected);
  });
});
