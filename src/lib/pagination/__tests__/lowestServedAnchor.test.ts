import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cursorAdvances, lowestServedAnchor } from "@/lib/pagination/feedTailCursor";

/**
 * The next anchor is the lowest position the page holds, not its last element (26 Dec 2026).
 *
 * Measured live on the feed, page 5 of `location=India&category=writing`: the request arrived with the anchor
 * `at: null, id: 19817f7f`, the page served `0b2c7f73` (below that anchor) and `d0511d3f` (above it), and it printed
 * them in score order. The stuck guard read the last element, `"d0" < "19"` is false, called the page stuck and
 * ended the list - with twenty-four rows still in the corpus and search serving them. The same cursor at pageSize 50
 * served 35 rows before the same judgement, which is the page-size dependence the sweep showed.
 *
 * These cells pin the position itself, and pin the call site, because the defect was a call site choosing the wrong
 * element and nothing said so.
 */
const rows = (...spec: Array<[string, string | null]>) => spec.map(([id, at]) => ({ id, posted_at: at }));

describe("the lowest position a served page holds", () => {
  it("is the smallest id in the null-posted segment, whatever the page's order", () => {
    // The live page, in the order it was printed: the lowest id is neither first nor last.
    const page = rows(
      ["93e9514a", null], ["d0511d3f", null], ["7c992dd6", null], ["0b2c7f73", null],
    );
    expect(lowestServedAnchor(page)).toEqual({ at: null, id: "0b2c7f73" });
    // And that position is one the walk can advance from, which the last element was not.
    expect(cursorAdvances({ at: null, id: "19817f7f" }, lowestServedAnchor(page)!)).toBe(true);
    expect(cursorAdvances({ at: null, id: "19817f7f" }, { at: null, id: "d0511d3f" })).toBe(false);
  });

  it("is the oldest posted_at, with the smallest id inside it, when every row is dated", () => {
    const page = rows(
      ["aaaa", "2026-12-20T00:00:00+00:00"],
      ["cccc", "2026-12-18T00:00:00+00:00"],
      ["bbbb", "2026-12-18T00:00:00+00:00"],
      ["dddd", "2026-12-19T00:00:00+00:00"],
    );
    expect(lowestServedAnchor(page)).toEqual({ at: "2026-12-18T00:00:00+00:00", id: "bbbb" });
  });

  it("is the undated row when a page holds both, because the cursor reads nulls last", () => {
    // This is the mixed case: a naive minimum would pick the oldest date and leave the undated rows unreachable,
    // while the cursor's own order puts every null-posted row after every dated one.
    const page = rows(
      ["eeee", "2026-12-18T00:00:00+00:00"],
      ["ffff", null],
      ["9999", "2026-12-19T00:00:00+00:00"],
    );
    expect(lowestServedAnchor(page)).toEqual({ at: null, id: "ffff" });
    // A dated anchor cannot advance into the null segment at all, which is why picking the date would strand them.
    expect(cursorAdvances({ at: "2026-12-18T00:00:00+00:00", id: "zzzz" }, { at: null, id: "ffff" })).toBe(true);
  });

  it("returns null for an empty page rather than a position that was never served", () => {
    expect(lowestServedAnchor([])).toBeNull();
    expect(lowestServedAnchor(null)).toBeNull();
    expect(lowestServedAnchor([null, { id: undefined }])).toBeNull();
  });

  it("is what the route's stuck guard reads", () => {
    // The defect was a call site, so the call site is the cell: reverting it to the last element has to red here.
    const src = readFileSync(join(process.cwd(), "src/app/api/jobs/recommended/route.ts"), "utf8");
    expect(src).toContain("lowestServedAnchor(paginatedJobs as any[])");
    expect(src).toMatch(/const lastServedHere = servedLowest/);
  });
});
