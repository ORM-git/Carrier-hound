import { describe, expect, it } from "vitest";
import { orderByPrintedScore } from "@/lib/jobs/orderByPrintedScore";

/**
 * A pin on the ordering step the recommended route now ends with, not a reproduction of the live disorder.
 *
 * The defect (26 Dec 2026, owner via main): the page's order arrives from the pool read, which happens BEFORE the body
 * read, while the number the card prints is computed from the body - so a row whose number moves when its body lands can
 * sit below a row it now outranks. `displayOrdered` in the recommended route already orders the degraded pool by the same
 * scorer family the printed number comes from, so that path agrees with itself; the disagreement is between ORDER TIME
 * and FORMAT TIME. This cell pins what the fix does to the page it is handed. The end-to-end reproduction needs a reader
 * with a resume, two rows whose order differs, and a body that arrives late and changes one row's number.
 */
const byPrinted = (row: any) => (typeof row?.matchScore === "number" && Number.isFinite(row.matchScore) ? row.matchScore : null);

describe("the page's order is the order of the numbers it prints", () => {
  it("orders a 25-row page by its printed numbers, not by the order it arrived in", () => {
    // Input order disagrees with the printed numbers: input is descending by id, numbers are not monotonic.
    const rows = Array.from({ length: 25 }, (_, i) => ({
      id: `j-${25 - i}`,
      matchScore: ((i * 7) % 25) / 25,
      posted_at: `2026-12-${String((i % 28) + 1).padStart(2, "0")}T00:00:00Z`,
    }));
    expect(new Set(rows.map((r) => r.matchScore)).size, "the fixture must print more than one number").toBeGreaterThan(1);
    const out = orderByPrintedScore([...rows], byPrinted).map((r) => r.matchScore as number);
    expect(out, "the printed number is non-increasing down the page").toEqual([...out].sort((a, b) => b - a));
  });

  it("keeps rows that print no number below every row that prints one, newest first among themselves", () => {
    const rows = [
      { id: "a", matchScore: null, posted_at: "2026-12-02T00:00:00Z" },
      { id: "b", matchScore: 40, posted_at: "2026-12-03T00:00:00Z" },
      { id: "c", matchScore: undefined, posted_at: "2026-12-04T00:00:00Z" },
      { id: "d", matchScore: 90, posted_at: "2026-12-05T00:00:00Z" },
    ];
    // The helper's own rule for the unnumbered: they sort last, and among themselves by recency and then by read order.
    // Stated here because "keeps their served order" would be the wrong claim - it is recency, not arrival.
    expect(orderByPrintedScore([...rows], byPrinted).map((r) => r.id)).toEqual(["d", "b", "c", "a"]);
  });
});
