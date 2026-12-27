/**
 * The salary currency a preference form starts from, keyed off the country the reader saved.
 *
 * The form used to default every account to USD, so an Indian reader opened Settings on a USD
 * salary target. Only the four currencies the form offers are returned; anything else falls back
 * to USD, which is the same default as before.
 */
const BY_CODE: Record<string, string> = {
  IN: "INR",
  US: "USD",
  GB: "GBP",
  // Euro area
  AT: "EUR",
  BE: "EUR",
  HR: "EUR",
  CY: "EUR",
  EE: "EUR",
  FI: "EUR",
  FR: "EUR",
  DE: "EUR",
  GR: "EUR",
  IE: "EUR",
  IT: "EUR",
  LV: "EUR",
  LT: "EUR",
  LU: "EUR",
  MT: "EUR",
  NL: "EUR",
  PT: "EUR",
  SK: "EUR",
  SI: "EUR",
  ES: "EUR",
};

const BY_NAME: Record<string, string> = {
  india: "INR",
  "united states": "USD",
  "united states of america": "USD",
  usa: "USD",
  "united kingdom": "GBP",
  uk: "GBP",
  england: "GBP",
  scotland: "GBP",
  wales: "GBP",
  ireland: "EUR",
  germany: "EUR",
  france: "EUR",
  spain: "EUR",
  italy: "EUR",
  netherlands: "EUR",
  portugal: "EUR",
  belgium: "EUR",
  austria: "EUR",
  finland: "EUR",
  greece: "EUR",
};

export function defaultSalaryCurrency(country?: string | null, countryCode?: string | null): string {
  const code = (countryCode || "").trim().toUpperCase();
  if (code && BY_CODE[code]) return BY_CODE[code];
  const name = (country || "").trim().toLowerCase();
  if (name && BY_NAME[name]) return BY_NAME[name];
  return "USD";
}
