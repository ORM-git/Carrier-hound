import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isJobEligible } from "@/lib/jobs/eligibility";
import { eligibilityOrFilter } from "@/lib/jobs/eligibilityPredicate";
import { matchesPostgrestOr } from "@/lib/jobs/__tests__/postgrestLogicTree";

/**
 * The rung reads carry the eligibility prefilter the strict reads drop (30 Dec 2026).
 *
 * `omitsEligibilityPrefilter` is computed once for the strict pool reads and was never passed to the rung read, so a
 * reader who set a place had the unindexable OR removed from the strict read and put back on the rung - the one read
 * with no location clause at all. The route change passes the same flag and the same overfetch to that read.
 *
 * Two claims are checked here, and neither is an opinion:
 *
 *   1. the served set cannot move, because the JS authority runs on every rung read's rows whatever the query did;
 *   2. the window has to widen, because with the prefilter gone the read stops after `rungLimit` raw rows instead of
 *      filtering the corpus until `pageSize` rows pass. The second half is measured, not assumed: it fails if the
 *      overfetch is dropped, which is what makes the cell worth having.
 *
 * The place rung is the case that matters. It has no complement, so it reads from the reader's own anchor and its
 * filters carry no location at all - which is exactly the shape measured here.
 */
const sample: any[] = JSON.parse(
  readFileSync(
    join(__dirname, "../../../../../lib/jobs/__tests__/fixtures_eligibility_sample.json"),
    "utf8"
  )
);

const READERS: Array<[string[], string[]]> = [
  [["IN"], ["India"]],
  [["US"], ["United States"]],
];

const PAGE_SIZE = 25;
/** `ELIGIBILITY_OVERFETCH_ROWS = pageSize * 4` (route.ts), the window the strict read already uses. */
const OVERFETCH = PAGE_SIZE * 4;

describe("the rung read with the eligibility prefilter left out", () => {
  for (const [codes, names] of READERS) {
    it(`serves the same rows as the prefiltered read for ${codes.join("+")}`, () => {
      const predicate = eligibilityOrFilter(codes, names);
      // The place rung's own filter set: every other strict filter kept, location dropped. So the read is the whole
      // corpus as far as the fixture can say, which is the widest window this change can be handed.
      const read = sample;
      const servedBefore = read
        .filter((row) => matchesPostgrestOr(predicate, row))
        .filter((row) => isJobEligible(row, codes));
      const servedAfter = read.filter((row) => isJobEligible(row, codes));

      // Nothing gained: a row the predicate would have dropped is dropped by the authority too.
      const gained = servedAfter.filter((row) => !matchesPostgrestOr(predicate, row));
      expect(gained.map((r) => r.id)).toEqual([]);
      // Nothing lost: the two served sets are the same set.
      expect(new Set(servedAfter.map((r) => r.id))).toEqual(new Set(servedBefore.map((r) => r.id)));
    });
  }

  it("the widened window still fills a page inside the country arm the rung read already carries", () => {
    // The rung read is not a corpus read: it carries the saved-country arm and the relevance gate, and those are what
    // make the window affordable. The keep rate is measured here rather than assumed, on the same 550 real rows.
    const sentinels = new Set(["XX", "UNKNOWN", "ALL", "WW"]);
    const inCountryArm = (row: any) =>
      row.country_code === "IN" ||
      (row.remote === true &&
        (row.country_code == null || sentinels.has(String(row.country_code))));
    const armRows = sample.filter(inCountryArm);
    const armKept = armRows.filter((row) => isJobEligible(row, ["IN"]));
    const keepRate = armKept.length / armRows.length;
    expect(armRows.length).toBeGreaterThan(100); // the cell is meaningless on a handful of rows

    const window = PAGE_SIZE + 1 + OVERFETCH;
    // With the overfetch the page fills; without it, it does not. Both halves in one cell, so deleting the overfetch
    // reds here rather than in production.
    expect(Math.floor(window * keepRate)).toBeGreaterThanOrEqual(PAGE_SIZE);
    expect(Math.floor((PAGE_SIZE + 1) * keepRate)).toBeLessThan(PAGE_SIZE);
  });

  it("the rung read passes the computed flag, and no call site re-spells it", () => {
    // The recurring defect is a rule enforced at one read site and forgotten at its sibling. The flag has one source
    // (`omitsEligibilityPrefilter`, computed once), and this cell is what keeps a future edit from writing a literal.
    const source = readFileSync(join(__dirname, "../route.ts"), "utf8");
    expect(source).toContain("false, eligibilityOmitted, eligibilityOverfetch),");
    expect(source).toContain(".slice(0, rungRawCap)");
    expect(source).toContain("rawRung.length >= rungRawCap");
    // The pre-change shape, which read the whole corpus without widening: it must not come back.
    expect(source).not.toContain("limit: pageSize + 1 + named.size,");
    expect(source).not.toContain(".slice(0, pageSize + 1);");
  });
});
