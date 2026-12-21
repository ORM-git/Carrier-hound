import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { orderByPrintedScore } from "../orderByPrintedScore";

/**
 * Row 1 (21 Dec): the dbPaging branch served the database's order and scored the rows afterwards, so a Free reader's
 * first page read 80, 73, 66, 49, 49, 80, 80, 80 (build 89b0218ad7aa, config-a). These cells pin the one rule that
 * stops a page contradicting its own cards.
 */
const row = (id: string, posted_at: string) => ({ id, posted_at });

describe("a page is ordered by the number it prints", () => {
  it("puts the highest number first even when the database returned it last", () => {
    const rows = [row("newest", "2026-12-21T00:00:00Z"), row("mid", "2026-12-20T00:00:00Z"), row("oldest", "2026-12-19T00:00:00Z")];
    const score = { newest: 16, mid: 49, oldest: 80 } as Record<string, number>;
    const out = orderByPrintedScore(rows, (r) => score[r.id]);
    expect(out.map((r) => r.id)).toEqual(["oldest", "mid", "newest"]);
    // The property the reader sees: the numbers run down the page, never up.
    const shown = out.map((r) => score[r.id]);
    for (let i = 1; i < shown.length; i++) expect(shown[i]).toBeLessThanOrEqual(shown[i - 1]);
  });

  it("keeps the read order for rows with no number, after the rows that have one", () => {
    const rows = [row("a", "2026-12-21T00:00:00Z"), row("b", "2026-12-20T00:00:00Z"), row("c", "2026-12-19T00:00:00Z")];
    const out = orderByPrintedScore(rows, (r) => (r.id === "c" ? 62 : null));
    expect(out.map((r) => r.id)).toEqual(["c", "a", "b"]);
  });

  it("breaks a tie by recency and then by the read order, so the result is deterministic", () => {
    const rows = [row("x", "2026-12-19T00:00:00Z"), row("y", "2026-12-21T00:00:00Z"), row("z", "2026-12-21T00:00:00Z")];
    expect(orderByPrintedScore(rows, () => 50).map((r) => r.id)).toEqual(["y", "z", "x"]);
  });

  it("is a no-op for a page of one, and does not mutate its input", () => {
    const rows = [row("only", "2026-12-21T00:00:00Z")];
    expect(orderByPrintedScore(rows, () => 70)).toEqual(rows);
    const three = [row("a", "2026-12-21T00:00:00Z"), row("b", "2026-12-20T00:00:00Z")];
    const before = three.map((r) => r.id);
    orderByPrintedScore(three, (r) => (r.id === "a" ? 1 : 2));
    expect(three.map((r) => r.id)).toEqual(before);
  });
});

describe("the dbPaging branch uses it (wiring, not the rule)", () => {
  // The rule above is worth nothing if the call site is not reached: the first attempt at this fix ordered the finished
  // WIRE rows instead, which carry no matchScore on this branch, so the comparator would have fallen through to recency
  // and the page would have shipped unchanged with the helper's cells green. This guard is the one that reds when the
  // call site is reverted. A runtime cell would be stronger; the fixture for it returns a Free reader's dbPaging rows
  // unscored, and a cell that cannot fail is worse than a guard that can.
  it("orders dbPageRows with the score function the wire builder prints from", () => {
    const src = readFileSync(join(process.cwd(), "src/app/api/jobs/recommended/route.ts"), "utf8");
    expect(src).toContain("import { orderByPrintedScore } from \"@/lib/jobs/orderByPrintedScore\";");
    expect(src).toContain("orderByPrintedScore(dbPageRows, (row: any) => sharedRawScore(row, displayAnswersFor(row), isPro, scoredAt))");
    // And the sorted assignment is what the branch serves, not a value computed and dropped.
    expect(src).toContain("? orderByPrintedScore(dbPageRows,");
  });
});
