/**
 * The eligibility rule as a PostgREST filter, so a query can return only rows the reader may take.
 *
 * eligibility.ts:268 `isJobEligible` is the authority: it decides eligibility for a row already in hand, and both
 * the search route and the scorer use it. This module expresses the same four rules as a `.or(...)` string so the
 * recommended feed can stop fetching rows it will reject. The two must agree row for row, which is what
 * eligibilityPredicate.test.ts measures against a real corpus sample - a disagreement there is a bug in this file,
 * not a licence to route around it.
 *
 * Rules, in the authority's order:
 * 1. worldwide: remote_scope or remote_eligibility says worldwide, or the location says so in words.
 * 2. a country the reader picked, by code or by name.
 * 3. remote with no known country, not restricted to a country, not onsite.
 * 4. everything else is ineligible - including a row with no country at all that is not remote, because unknown is
 *    not the same as eligible.
 */
import { getCountryCodeClause } from "@/lib/countries";

const WORLDWIDE_WORDS = ["worldwide", "work from anywhere", "anywhere in the world", "global", "all timezones"];

export function eligibilityOrFilter(countryCodes: readonly string[], countryNames: readonly string[] = []): string {
  const clauses: string[] = [
    "remote_scope.eq.worldwide",
    "remote_eligibility.eq.worldwide",
    ...WORLDWIDE_WORDS.map((w) => `location.ilike.%${w}%`),
  ];
  for (const code of countryCodes) {
    if (!code) continue;
    const codeClause = getCountryCodeClause(code);
    if (codeClause) clauses.push(codeClause);
  }
  for (const name of countryNames) {
    if (!name) continue;
    clauses.push(`country.ilike.%${name}%`);
    clauses.push(`location.ilike.%${name}%`);
  }
  // Rule 3. Every comparison here is null-tolerant on purpose: `remote_eligibility` is null on most rows, and a
  // bare `neq` on a null column evaluates to NULL in SQL, so the whole `and` came out false and the predicate
  // dropped a remote row the authority admits (the Free India fixture, "remote-junior"). `is.null OR neq` is the
  // SQL form of the JS check, which simply requires the value not to be the restricted sentinel.
  clauses.push(
    "and(remote.eq.true," +
      "or(remote_scope.is.null,remote_scope.neq.onsite)," +
      "or(remote_eligibility.is.null,remote_eligibility.neq.country_restricted)," +
      // The authority treats the remote-anywhere sentinels as "no known country" (countries.ts:279, isRemoteAnywhereCode),
      // and `is null` alone does not: XX, UNKNOWN, ALL and WW are values, so a remote row carrying one was dropped by
      // this clause and kept by the authority - tens of thousands of rows, since XX is the 9 Dec backfill's own value for
      // remote and unknown jobs. Listed explicitly rather than left to the JS filter, because a prefilter may only ever
      // over-admit.
      "or(country_code.is.null,country_code.in.(XX,UNKNOWN,ALL,WW)))"
  );
  return clauses.join(",");
}

/**
 * The same rule restricted to the branches an index can serve: the partial btree on remote_scope, the partial btree on
 * country_code, and the GIN trigram index on location. Every clause here is one of `eligibilityOrFilter`'s clauses, so
 * this admits a SUBSET of what the full predicate admits - which is what makes it safe to try first and fall back to
 * the full predicate whenever it does not fill the page.
 *
 * Excluded on purpose, because no index can serve them: `remote_eligibility.eq.worldwide` (no index),
 * `country.ilike.%name%` (no trigram index on country), and the null-tolerant `and(...)` branch (its predicates are
 * `is.null`/`neq`, which are not equality probes). Measured on 13 Dec across 686,693 active rows: the full predicate
 * admits 42,078 for an India reader, the indexed branches cover 33,662 of them, and NOT ONE row is admitted only by
 * the null-tolerant branch - so today the probe loses nothing, and the fallback is what keeps that true if it changes.
 */
export function eligibilityIndexedFilter(countryCodes: readonly string[], countryNames: readonly string[] = []): string {
  const clauses: string[] = ["remote_scope.eq.worldwide", ...WORLDWIDE_WORDS.map((w) => `location.ilike.%${w}%`)];
  for (const code of countryCodes) {
    if (!code) continue;
    const codeClause = getCountryCodeClause(code);
    if (codeClause) clauses.push(codeClause);
  }
  // The name branch keeps only its indexed half: the location ILIKE, not the country one.
  for (const name of countryNames) {
    if (!name) continue;
    clauses.push(`location.ilike.%${name}%`);
  }
  return clauses.join(",");
}
