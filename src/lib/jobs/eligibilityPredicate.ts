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
const WORLDWIDE_WORDS = ["worldwide", "work from anywhere", "anywhere in the world", "all timezones"];

export function eligibilityOrFilter(countryCodes: readonly string[], countryNames: readonly string[] = []): string {
  const clauses: string[] = [
    "remote_scope.eq.worldwide",
    "remote_eligibility.eq.worldwide",
    ...WORLDWIDE_WORDS.map((w) => `location.ilike.%${w}%`),
  ];
  for (const code of countryCodes) {
    if (!code) continue;
    clauses.push(`country_code.eq.${code.toUpperCase()}`);
  }
  for (const name of countryNames) {
    if (!name) continue;
    clauses.push(`country.ilike.%${name}%`);
    clauses.push(`location.ilike.%${name}%`);
  }
  clauses.push("and(remote.eq.true,remote_scope.neq.onsite,remote_eligibility.neq.country_restricted,country_code.is.null)");
  return clauses.join(",");
}
