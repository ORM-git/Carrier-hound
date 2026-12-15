import { describe, expect, it } from "vitest";
import sample from "./fixtures/categorySample15Dec.json";
import { detectCategory } from "../../../../scripts/utils/sanitizer";

/**
 * The 15 Dec sample, kept as a fixture so the next rule change is measured against the same 200 rows instead of a
 * fresh sample. Error rates are only comparable when the rows are.
 *
 * The sample: 200 active rows, random within each category by md5(id), titles hand-checked against their stored
 * category. After the 15 Dec rules the hand-checked error counts were devops 6/50, marketing 8/40, design 8/30,
 * sales 0/25, engineering 1/25, other 16/30.
 *
 * What this test guards: every row whose title the hand-check judged CORRECT must keep the category the rules gave it
 * on 15 Dec. A rule change that moves one of those rows is a regression and has to be argued for here, not absorbed.
 * Rows judged WRONG are data, not assertions - a later fix is supposed to move them, so only their recorded verdict
 * and current answer are kept for the next comparison.
 */
const okRows = sample.rows.filter((r) => r.verdict_15dec === "ok");

describe("the 15 Dec category sample", () => {
  it("has the 200 rows and the per-category split it was recorded with", () => {
    expect(sample.rows).toHaveLength(200);
    const counts = sample.rows.reduce<Record<string, number>>((acc, r) => {
      acc[r.category_at_sample] = (acc[r.category_at_sample] || 0) + 1;
      return acc;
    }, {});
    expect(counts).toEqual({ devops: 50, marketing: 40, design: 30, sales: 25, engineering: 25, other: 30 });
  });

  it("keeps every hand-checked correct row in the category the rules gave it", () => {
    const moved = okRows
      .map((r) => ({ title: r.title, was: r.category_after_15dec_rules, now: detectCategory(r.title) }))
      .filter((r) => r.was !== r.now);
    expect(moved).toEqual([]);
  });

  it("records the error counts the sample measured, so a later run can be compared", () => {
    // Not an assertion about the rules: this pins the numbers the 15 Dec work reported.
    expect(sample.wrong_by_category_after_15dec_rules).toEqual({
      devops: { sampled: 50, wrong: 6 },
      marketing: { sampled: 40, wrong: 8 },
      design: { sampled: 30, wrong: 8 },
      sales: { sampled: 25, wrong: 0 },
      engineering: { sampled: 25, wrong: 1 },
      other: { sampled: 30, wrong: 16 },
    });
  });
});
