/**
 * Whether the strict pool read leaves the eligibility prefilter out of the query.
 *
 * Main, 19 Dec 2026: with a location filter on, the recommended pool query is unaffordable - measured live, the same
 * page answers healthy in 0.9-1.5s without a location and takes 5.0-7.2s with one, degraded on every sample. The
 * location clause is served by the GIN trigram index on location; the eligibility OR carries
 * `remote_eligibility.eq.worldwide`, which no index can serve, so the planner cannot drive the whole predicate from
 * that index.
 *
 * The prefilter is safe to drop for exactly that read and no other: the JS authority (applyEligibilityFilter) runs on
 * the pool rows either way and is what decides, and the predicate never drops a row that authority admits
 * (eligibilityPredicate.test.ts, row for row over 550 real rows). locationEligibilityOmission.test.ts pins the other
 * half - that the served set is the same with the prefilter and without it, under a location filter.
 *
 * Narrow on purpose: no location filter, no eligibility, or an "all" location keeps the query exactly as it was. The
 * change is meant to buy back the read that a location filter made unaffordable, not to reshape every pool query.
 */
export function omitsEligibilityPrefilter(args: {
  location: unknown;
  eligibilityActive: boolean;
  eligibilityCodeCount: number;
}): boolean {
  const location = args.location == null ? "" : String(args.location).trim().toLowerCase();
  if (!location || location === "all") return false;
  if (!args.eligibilityActive) return false;
  return args.eligibilityCodeCount > 0;
}
