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
