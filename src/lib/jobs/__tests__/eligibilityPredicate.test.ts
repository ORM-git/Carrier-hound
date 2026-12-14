import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isJobEligible } from "@/lib/jobs/eligibility";
import { eligibilityOrFilter } from "@/lib/jobs/eligibilityPredicate";
import { matchesPostgrestOr } from "@/lib/jobs/__tests__/postgrestLogicTree";

/**
 * The predicate must agree with the authority row for row. This runs both over 550 real rows pulled from the
 * corpus, stratified by the branch each one exercises, and reports every disagreement by bucket - so a rule the SQL
 * cannot express shows up as a named row rather than as a feed that quietly serves the wrong jobs.
 */
const sample: any[] = JSON.parse(readFileSync(join(__dirname, "fixtures_eligibility_sample.json"), "utf8"));
const EXPR = eligibilityOrFilter(["IN"], ["India"]);

describe("eligibility predicate", () => {
  // The contract is one-directional on purpose. The SQL predicate narrows what the query fetches; it must never
  // drop a row the authority admits (a false negative is a job the reader could take and never sees). Where it
  // over-admits, the JS filter after the query removes the row - that is the belt and braces, not a failure.
  //
  // Measured: the only over-admission is rule 3, a remote row with no country_code whose location names a foreign
  // country ("Hong Kong", "United States; United Kingdom"). That check walks the country-name table, and writing it
  // as SQL would mean one NOT ILIKE clause per country - a query string nobody should send. It stays in JS.
  it("never drops a row isJobEligible admits", () => {
    const falseNegatives = sample.filter((row) => isJobEligible(row, ["India"]) && !matchesPostgrestOr(EXPR, row));
    if (falseNegatives.length) {
      for (const r of falseNegatives.slice(0, 8)) {
        console.log("  FALSE NEGATIVE", r._bucket, JSON.stringify({ cc: r.country_code, country: r.country, loc: r.location, remote: r.remote, scope: r.remote_scope, elig: r.remote_eligibility }));
      }
    }
    expect(falseNegatives.length).toBe(0);
  });

  it("over-admits only the remote-with-no-country rows whose location names a foreign country", () => {
    const overAdmitted = sample.filter((row) => !isJobEligible(row, ["India"]) && matchesPostgrestOr(EXPR, row));
    // Two known gaps, both named rather than tolerated:
    // 1. a remote row with no country_code whose location names a foreign country (the JS walks the country table);
    // 2. a location that says "India" but means Indiana - the JS has a strict Indiana guard, `ilike %India%` does not.
    const unexplained = overAdmitted.filter((r) => {
      const remoteNoCode = r.remote === true && !r.country_code;
      const indiana = /indiana/i.test(String(r.location || ""));
      return !remoteNoCode && !indiana;
    });
    expect(unexplained.map((r) => ({ bucket: r._bucket, loc: r.location, cc: r.country_code }))).toEqual([]);
    // The share, so a change that widens it is visible in the test rather than in production.
    expect(overAdmitted.length).toBeLessThan(sample.length * 0.1);
  });

  // The 550-row corpus cannot cover this: production has zero active rows with a null remote_scope or
  // remote_eligibility (measured 13 Dec: 0 of 685,815), and both columns are nullable in the schema
  // (remote_eligibility defaults to 'unknown', remote_scope has no default). So the null shape is written by
  // hand, and it is the shape that made the predicate drop a row the authority admits: a bare `neq` on a null
  // column evaluates NULL and takes the whole `and` with it.
  it("admits the nullable rule-3 shape the corpus does not contain", () => {
    const row = (over: Record<string, unknown>) => ({
      id: "synthetic", title: "Synthetic", company: "C", category: "engineering", job_type: "full-time",
      remote: true, remote_scope: null, remote_eligibility: null, country_code: null, country: null,
      location: "Remote", status: "active", is_active: true, ...over,
    });
    const cases: Array<[string, any, boolean]> = [
      ["scope null, eligibility null", row({}), true],
      ["scope remote, eligibility null", row({ remote_scope: "remote" }), true],
      ["scope null, eligibility unknown", row({ remote_eligibility: "unknown" }), true],
      ["eligibility country_restricted", row({ remote_scope: "remote", remote_eligibility: "country_restricted" }), false],
      ["scope onsite", row({ remote_scope: "onsite", remote_eligibility: "unknown" }), false],
    ];
    for (const [name, r, expected] of cases) {
      const js = isJobEligible(r, ["India"]);
      const sql = matchesPostgrestOr(EXPR, r);
      expect({ name, js, sql }).toEqual({ name, js: expected, sql: expected });
    }
  });
});
