import { afterEach, describe, expect, it, vi } from "vitest";
import { arrivalAgeLabel, postedAgeLabel } from "../cardAge";

const NOW = Date.parse("2026-12-09T18:00:00Z");
const ago = (ms: number) => new Date(NOW - ms).toISOString();

describe("arrivalAgeLabel (the card's age at every viewport)", () => {
  it("renders one label for one arrival", () => {
    expect(arrivalAgeLabel(ago(30_000), NOW)).toBe("Added today");
    expect(arrivalAgeLabel(ago(5 * 3_600_000), NOW)).toBe("Added 5 hours ago");
    expect(arrivalAgeLabel(ago(4 * 86_400_000), NOW)).toBe("Added 4 days ago");
    expect(arrivalAgeLabel(ago(45 * 86_400_000), NOW)).toBe("");
  });

  it("shows card arrival labels through day five, then omits the tag", () => {
    expect(arrivalAgeLabel(ago(5 * 86_400_000), NOW)).toBe("Added 5 days ago");
    expect(arrivalAgeLabel(ago(6 * 86_400_000), NOW)).toBe("");
  });

  it("unknown, blank, unparseable or future arrival renders nothing, never an invented age", () => {
    for (const v of [null, undefined, "", "   ", "not-a-date"]) {
      expect(arrivalAgeLabel(v as any, NOW)).toBe("");
    }
    expect(arrivalAgeLabel(new Date(NOW + 3_600_000).toISOString(), NOW)).toBe("");
  });
});

describe("postedAgeLabel (posted_at surfaces, clamped)", () => {
  afterEach(() => vi.restoreAllMocks());

  it("clamps a future posted_at to Just now and logs it once (owner report 9 Dec: 2026-12-30)", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const future = "2026-12-30T00:00:00+00:00";
    expect(postedAgeLabel(future, NOW)).toBe("Just now");
    expect(postedAgeLabel(future, NOW)).toBe("Just now");
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain("2026-12-30");
  });

  it("tolerates small clock skew without logging", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(postedAgeLabel(new Date(NOW + 60_000).toISOString(), NOW)).toBe("Just now");
    expect(warn).not.toHaveBeenCalled();
  });

  // Owner, 27 Dec 2026: no "Posted" on a date. It is our first sight for a job with no posting date.
  it("a real date gives its real age, with no word in front", () => {
    expect(postedAgeLabel(ago(90 * 60_000), NOW)).toBe("1 hour ago");
    // Owner, 20 Dec 2026 (via main): past thirty days the label carries the REAL age, never "Posted recently".
    expect(postedAgeLabel(ago(45 * 86_400_000), NOW)).toBe("1 mo ago");
    expect(postedAgeLabel(ago(400 * 86_400_000), NOW)).toBe("13 mo ago");
    expect(postedAgeLabel(ago(29 * 86_400_000), NOW)).toBe("29 days ago");
    expect(postedAgeLabel(ago(30 * 86_400_000), NOW)).toBe("1 mo ago");
    expect(postedAgeLabel("", NOW)).toBe("");
  });

  it("a feed literal is not a timestamp: main's wording, never a bare Today (owner 9 Dec)", () => {
    for (const v of ["today", "Today", "TODAY", "recently", "recently posted"]) {
      expect(postedAgeLabel(v, NOW)).toBe("Posted recently");
    }
  });

  it("a missing or unparseable date renders nothing at all", () => {
    for (const v of [null, undefined, "", "   ", "invalid-date-format"]) {
      expect(postedAgeLabel(v as any, NOW)).toBe("");
    }
  });
});
