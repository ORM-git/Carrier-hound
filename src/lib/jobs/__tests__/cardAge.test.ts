import { afterEach, describe, expect, it, vi } from "vitest";
import { arrivalAgeLabel, postedAgeLabel } from "../cardAge";

const NOW = Date.parse("2026-12-09T18:00:00Z");
const ago = (ms: number) => new Date(NOW - ms).toISOString();

describe("arrivalAgeLabel (the card's age at every viewport)", () => {
  it("renders one label for one arrival", () => {
    expect(arrivalAgeLabel(ago(30_000), NOW)).toBe("Just now");
    expect(arrivalAgeLabel(ago(5 * 3_600_000), NOW)).toBe("5 hours ago");
    expect(arrivalAgeLabel(ago(4 * 86_400_000), NOW)).toBe("4 days ago");
    expect(arrivalAgeLabel(ago(45 * 86_400_000), NOW)).toBe("1 mo ago");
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

  it("keeps the posted wording for a real date", () => {
    expect(postedAgeLabel(ago(90 * 60_000), NOW)).toBe("1 hour ago");
    expect(postedAgeLabel("today", NOW)).toBe("Today");
    expect(postedAgeLabel("", NOW)).toBe("");
  });
});
