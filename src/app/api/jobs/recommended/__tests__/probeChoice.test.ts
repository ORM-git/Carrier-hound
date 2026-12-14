import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { probeFillsThePage } from "@/lib/jobs/probeChoice";

/**
 * The branch choice, with no clock in it.
 *
 * The route-level test used to cover this by asserting which read happened last, and it broke at 2000, 3000, 4000 and
 * 5000ms because that line measured the machine. The decision itself is a pure comparison - a probe that returns at
 * least the rows the page needs means the full predicate is never read - so it is asserted here, where nothing races,
 * and the route test keeps only what is true on both paths.
 */
describe("the indexed probe is preferred whenever it fills the page", () => {
  it("a probe with the rows the page needs wins", () => {
    expect(probeFillsThePage(5, 5)).toBe(true);
    expect(probeFillsThePage(9, 5)).toBe(true);
  });

  it("a short probe does not win, so the full predicate is read instead", () => {
    expect(probeFillsThePage(4, 5)).toBe(false);
    expect(probeFillsThePage(0, 5)).toBe(false);
  });

  it("the route actually consults it, rather than re-deciding inline", () => {
    // A source assertion, in the same shape as scripts/test-flags-registry.ts: the decision has one home, and the route
    // is the caller. Without this, the predicate could be tested and the route could quietly stop using it.
    const route = readFileSync(join(process.cwd(), "src/app/api/jobs/recommended/route.ts"), "utf8");
    expect(route).toContain("probeFillsThePage(probeRows.length, neededRows)");
    expect(route).not.toContain("probeRows.length >= neededRows");
  });
});
