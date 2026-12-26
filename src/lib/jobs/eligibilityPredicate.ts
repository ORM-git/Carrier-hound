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

/**
 * Measured 26 Dec 2026 on the India profile (eligibilityCodes ['IN'], eligibilityNames ['India'], strict visible set
 * 731,933 rows): this file's under-admission is about 1,200 rows, 0.16% of the set - not a tier, and the note below that
 * used to say "tens of thousands" was wrong by an order of magnitude.
 * - the word list: the worldwide-word bucket is 356 rows and every one of them matches on "global" alone - the word the
 *   authority's regex has and this SQL list used to omit. That is the gap this row fixes.
 * - the rule-3 sentinel arm: up to 844 rows (the XX count below).
 * The country_code IS NULL bucket, 84,040 rows, is NOT part of it: 83,628 of them are not remote and 416 are
 * country_restricted, so the authority rejects those too - 0 unexplained, and rule 3's NULL arm produces no gap. The
 * remote=true AND remote_eligibility='worldwide' bucket is 0, and zero by construction.
 */
const WORLDWIDE_WORDS = ["worldwide", "work from anywhere", "anywhere in the world", "global", "all timezones"];

export function eligibilityOrFilter(countryCodes: readonly string[], countryNames: readonly string[] = []): string {
  const clauses: string[] = [
    // `remote_scope.eq.worldwide` used to open this list and is gone (26 Dec 2026): remote_scope has n_distinct 3 -
    // onsite, remote, hybrid - and never holds 'worldwide', so the clause matched no row on any table. Dead rather than
    // redundant: removing it cannot change a single row, and it was one more probe in a disjunction that blocks the
    // index. The authority's rule 1 still reads remote_scope, because it decides rows already in hand and has to stay a
    // faithful mirror of the intent rather than of the data.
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
      // this clause and kept by the authority. Measured 26 Dec 2026 on the India profile: remote rows carrying
      // country_code 'XX' are 13,296, the OR drops 13,043 of them, and 12,199 of those are country_restricted and
      // rejected by the authority too - leaving up to 844 that it keeps unless their location names a foreign country.
      // Listed explicitly rather than left to the JS filter, because a prefilter may only ever over-admit.
      "or(country_code.is.null,country_code.in.(XX,UNKNOWN,ALL,WW)))"
  );
  return clauses.join(",");
}

/**
 * The same rule restricted to the branches an index can serve: the partial btree on country_code and the GIN trigram
 * index on location. (The partial btree on remote_scope is no longer one of them: its only clause here was
 * `remote_scope.eq.worldwide`, removed on 26 Dec as dead - the column never holds that value.) Every clause here is one of `eligibilityOrFilter`'s clauses, so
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
  const clauses: string[] = [...WORLDWIDE_WORDS.map((w) => `location.ilike.%${w}%`)];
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
