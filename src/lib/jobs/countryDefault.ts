/**
 * The country a reader gets when they pick none.
 *
 * Owner, 19 Dec 2026, 12:25: "Kardoo india and wo bug fix kar". Until this, an arrival with no country filter read the
 * worldwide feed: 7,46,382 active jobs, of which India is 36,419 (4.9%) and the US 3,90,035. So the first cards a new
 * reader saw were foreign ones - finance was 7.1% India, which is why that feed opened on foreign employers.
 *
 * Three rules, and the order between them is the whole behaviour:
 *   1. a country in the request wins - the reader's own click, a shared link, or a reload;
 *   2. a saved country wins over the default, because the reader set it;
 *   3. otherwise the default applies, and the control shows it so it can be changed.
 *
 * The default is one constant, imported by everything that needs it, so the demo and the signed-in feed cannot drift
 * apart on what "no choice" means.
 */
export const DEFAULT_COUNTRY_CODE = "IN";

/** The country the request named, from the same aliases the page restores from. */
export function countryFromRequest(search: string): string {
  const params = new URLSearchParams(search);
  return (params.get("country") || params.get("countryCode") || params.get("country_code") || "").trim();
}

/** What the country control is seeded with: the default, only when neither the request nor the account named one. */
export function defaultCountryCode(requestSearch: string, savedCountryCode: unknown): string {
  if (countryFromRequest(requestSearch)) return "";
  const saved = typeof savedCountryCode === "string" ? savedCountryCode.trim() : "";
  return saved ? "" : DEFAULT_COUNTRY_CODE;
}
