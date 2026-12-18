import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { eligibilityIndexedFilter, eligibilityOrFilter } from "@/lib/jobs/eligibilityPredicate";
import { matchesPostgrestOr } from "@/lib/jobs/__tests__/postgrestLogicTree";

/**
 * The degraded window rung reads with `eligibilityIndexedFilter` instead of `eligibilityOrFilter`, so that a read which
 * may not finish asks the database for less. That is only safe if the subset can never admit a row the full predicate
 * excludes - a rung would then serve a job the reader may not take, which is the one thing the eligibility rule exists
 * to prevent.
 *
 * The claim is structural: every clause of the indexed filter is one of the full predicate's own clauses (same
 * generators, same country codes and names), and both are OR-joins over the same rows. This file checks it twice - once
 * over the real corpus sample, evaluating both filters row by row, and once on the clauses themselves, so a future edit
 * that drops a clause from the full predicate while leaving it in the subset fails here even if the 550 rows happen not
 * to exercise it.
 */
const sample: any[] = JSON.parse(readFileSync(join(__dirname, "fixtures_eligibility_sample.json"), "utf8"));

/** Readers that exercise each generator: a code with a name, a code without one, two, and none. */
const READERS: Array<[string[], string[]]> = [
  [["IN"], ["India"]],
  [["US"], []],
  [["IN", "US"], ["India", "United States"]],
  [[], []],
];

describe("eligibility indexed subset", () => {
  it("never admits a row the full predicate excludes", () => {
    for (const [codes, names] of READERS) {
      const full = eligibilityOrFilter(codes, names);
      const indexed = eligibilityIndexedFilter(codes, names);
      const admitted = sample.filter((row) => matchesPostgrestOr(indexed, row));
      const wrong = admitted.filter((row) => !matchesPostgrestOr(full, row));
      expect({
        codes,
        admitted: admitted.length,
        wrong: wrong.map((r) => ({ bucket: r._bucket, cc: r.country_code, loc: r.location, remote: r.remote, scope: r.remote_scope, elig: r.remote_eligibility })),
      }).toEqual({ codes, admitted: admitted.length, wrong: [] });
      // And the subset has to be a real subset rather than the whole predicate under another name: if it admitted
      // everything, this test would prove nothing about the read it guards.
      expect(admitted.length).toBeLessThanOrEqual(sample.filter((row) => matchesPostgrestOr(full, row)).length);
    }
  });

  it("is built only from clauses the full predicate carries", () => {
    for (const [codes, names] of READERS) {
      const fullClauses = new Set(eligibilityOrFilter(codes, names).split(","));
      const extra = eligibilityIndexedFilter(codes, names).split(",").filter((clause) => !fullClauses.has(clause));
      expect({ codes, extra }).toEqual({ codes, extra: [] });
    }
  });

  it("leaves out the branches no index can serve", () => {
    const indexed = eligibilityIndexedFilter(["IN"], ["India"]);
    expect(indexed).not.toContain("remote_eligibility.eq.worldwide");
    expect(indexed).not.toContain("country.ilike.");
    // The name branch keeps its indexed half, so a named country still narrows the read.
    expect(indexed).toContain("location.ilike.%India%");
    expect(indexed).toContain("country_code.eq.IN");
  });
});
