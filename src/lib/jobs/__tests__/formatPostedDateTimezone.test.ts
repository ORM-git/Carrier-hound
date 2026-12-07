import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { formatPostedDate } from "../formatPostedDate";

describe("formatPostedDate is timezone-safe for relative labels (Frontend row: Timezone-safe date display)", () => {
  afterEach(() => vi.useRealTimers());

  it("gives the same label for one instant written with different UTC offsets", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-03T12:00:00Z"));
    const instants = [
      "2026-12-03T07:00:00Z", // 5h ago
      "2026-12-03T02:00:00-05:00",
      "2026-12-03T12:30:00+05:30",
      "2026-12-03T16:00:00+09:00",
    ];
    const labels = instants.map((s) => formatPostedDate(s));
    expect(new Set(labels).size).toBe(1);
    expect(labels[0]).toBe("5h ago");
  });

  describe("across a daylight-saving change (US 8 Mar 2026, 2:00 local jumps to 3:00)", () => {
    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-03-08T12:00:00Z"));
    });
    it("counts elapsed hours, not wall-clock hours", () => {
      expect(formatPostedDate("2026-03-08T01:00:00-05:00")).toBe("6h ago"); // 06:00Z
      expect(formatPostedDate("2026-03-08T03:30:00-04:00")).toBe("4h ago"); // 07:30Z
    });
    it("treats a post 24 elapsed hours ago as Yesterday even though local days differ", () => {
      expect(formatPostedDate("2026-03-07T12:00:00Z")).toBe("Yesterday");
    });
  });

  it("does not throw on an unparseable string and currently returns the text 'Invalid Date' (known gap, owner decides)", () => {
    expect(() => formatPostedDate("not a date")).not.toThrow();
    expect(formatPostedDate("not a date")).toBe("Invalid Date");
  });
});
