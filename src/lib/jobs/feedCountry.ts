import { isExplicitClear } from "@/lib/preferences/savedValueOverride";

/**
 * The country a feed request runs under when the reader has not chosen one.
 *
 * Owner, 19 Dec 2026, in his words: "Kardoo india". A reader who picks no country sees India jobs; before this the
 * feed ran worldwide, so Finance showed 7.1% India and foreign cards came first. This is a deliberate default, not a
 * fallback that happened to be lying around.
 *
 * Three inputs, in the order the page already resolves them (src/app/jobs/page.tsx:2030):
 *   - the URL's country, which is what the reader picked;
 *   - the identity country from their saved preferences, which is what they picked once and kept;
 *   - nothing at all.
 *
 * `"all"` is NOT nothing: it is the reader asking for every country, and it passes through untouched. Collapsing the
 * two is how a default silently overwrites a deliberate choice on the next reload.
 */
export const DEFAULT_FEED_COUNTRY = "IN";

export function resolveFeedCountry(
  queryCountryCode: string | null | undefined,
  identityCountry: string | null | undefined,
  fallback: string = DEFAULT_FEED_COUNTRY,
): string {
  const query = (queryCountryCode || "").trim();
  if (query) return query; // includes "all": an explicit worldwide choice stays worldwide
  const identity = (identityCountry || "").trim();
  if (identity) return identity;
  return fallback;
}

/**
 * The same default, for a signed-out request that reaches /api/jobs/recommended without naming a place (1 Jan 2027).
 *
 * The page has sent `resolveFeedCountry`'s answer since 19 Dec, so the default held for anyone who came through it and
 * for nobody else: a request with no country was answered with the newest rows of the whole corpus, and those can all be
 * in one country (read live, 1 Jan: the first eight were all US).
 *
 * This is the product's home market, not a guess about the visitor: nothing about the request (its IP, its language)
 * is read. The answer says it was applied, and what it cost, in `appliedEligibility`, as it does for a named country.
 * "" means the request said where, so the default stands aside. A country of "all" or "any" is saying where: every
 * country.
 */
export function guestFeedCountry(params: { get(name: string): string | null }): string {
  const sent = (name: string) => (params.get(name) || "").trim();
  if (["countryCode", "country_code", "country"].some((name) => sent(name))) return "";
  if (["location", "locations"].some((name) => sent(name) && !isExplicitClear(sent(name)))) return "";
  return resolveFeedCountry("", "");
}
