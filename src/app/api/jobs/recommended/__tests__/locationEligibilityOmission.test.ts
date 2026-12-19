import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isJobEligible } from "@/lib/jobs/eligibility";
import { eligibilityOrFilter } from "@/lib/jobs/eligibilityPredicate";
import { matchesPostgrestOr } from "@/lib/jobs/__tests__/postgrestLogicTree";

/**
 * Main, 19 Dec: with a location filter on, the recommended pool query stops asking for the eligibility predicate and
 * lets the JS authority decide, because that OR is what made the read unaffordable (measured live: 5.0-7.2s and a
 * degraded flag on every sample, against 0.9-1.5s for the same page without the location filter).
 *
 * That is only safe if it changes nothing the reader is served. The claim has two halves and both are checked here over
 * the same 550 real rows eligibilityPredicate.test.ts uses:
 *
 *   1. nothing is LOST - every row the query would have admitted with the predicate is in the wider read, and the
 *      authority admits it, so it survives to the page;
 *   2. nothing is GAINED - a row the predicate would have dropped is dropped by the authority too, so it never reaches
 *      the page just because the query stopped filtering it.
 *
 * If either half fails, the omission serves a different set and the change is wrong.
 */
const sample: any[] = JSON.parse(readFileSync(join(__dirname, "../../../../../lib/jobs/__tests__/fixtures_eligibility_sample.json"), "utf8"));

const READERS: Array<[string[], string[]]> = [
  [["IN"], ["India"]],
  [["US"], ["United States"]],
];
/** Patterns the sample actually contains, so the location clause is doing work rather than matching nothing. */
const LOCATIONS = ["India", "Remote", "United States", "San Francisco", "New York"];

const locationMatches = (row: any, pattern: string) => String(row.location ?? "").toLowerCase().includes(pattern.toLowerCase());

describe("the pool query with the eligibility prefilter left out, under a location filter", () => {
  for (const [codes, names] of READERS) {
    for (const location of LOCATIONS) {
      it(`serves the same rows for ${codes.join("+") || "no codes"} in ${location}`, () => {
        const predicate = eligibilityOrFilter(codes, names);
        const withPredicate = sample.filter((row) => locationMatches(row, location) && matchesPostgrestOr(predicate, row));
        const withoutPredicate = sample.filter((row) => locationMatches(row, location));
        const servedBefore = withPredicate.filter((row) => isJobEligible(row, codes));
        const servedAfter = withoutPredicate.filter((row) => isJobEligible(row, codes));

        // 2. nothing gained: the authority admits nothing the predicate would have excluded...
        const gained = servedAfter.filter((row) => !matchesPostgrestOr(predicate, row));
        expect(gained.map((r) => r.id)).toEqual([]);
        // ...which makes the two served sets the same set.
        expect(new Set(servedAfter.map((r) => r.id))).toEqual(new Set(servedBefore.map((r) => r.id)));
        // 1. nothing lost: every row the predicate admitted is in the wider read to begin with.
        const lost = withPredicate.filter((row) => !withoutPredicate.includes(row));
        expect(lost.map((r) => r.id)).toEqual([]);
      });
    }
  }

  it("the wider read is strictly wider, which is the cost being paid", () => {
    const codes = ["IN"];
    const rows = sample.filter((row) => locationMatches(row, "India"));
    const eligible = rows.filter((row) => isJobEligible(row, codes));
    expect(rows.length).toBeGreaterThan(eligible.length);
  });
});
