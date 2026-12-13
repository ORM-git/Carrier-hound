import { COUNTRY_CODE_TO_NAME } from "@/lib/countries";

/**
 * Display only. `jobs.location` is stored exactly as the source sent it and this never writes back: the formatter
 * rewrites the string for the reader at the render boundary.
 *
 * Why it exists: SmartRecruiters sends "City, RegionCode, countrycode" with the country lowercased - 33,549 active
 * rows, across the US, France, the UK, India, Germany, Australia, Canada and more. Stored verbatim, a card reads
 * "AECOM, Gurugram, HR, in". No surface builds that string; they all print the stored value, so this is one place.
 *
 * The rule that keeps it safe: if the trailing token is not a country code this table knows, the whole string is
 * returned untouched. A formatter that guesses turns a correct location into a wrong one, and a wrong location is
 * worse for the reader than an ugly one - it breaks what the city filter means even though the filter is untouched.
 */

/** ISO 3166-2:IN codes seen in the corpus, mapped to the state names a reader recognises. */
const IN_STATES: Record<string, string> = {
  AN: "Andaman and Nicobar Islands",
  AP: "Andhra Pradesh",
  AR: "Arunachal Pradesh",
  AS: "Assam",
  BR: "Bihar",
  CG: "Chhattisgarh",
  CH: "Chandigarh",
  DD: "Dadra and Nagar Haveli and Daman and Diu",
  DL: "Delhi",
  DN: "Dadra and Nagar Haveli and Daman and Diu",
  GA: "Goa",
  GJ: "Gujarat",
  HP: "Himachal Pradesh",
  HR: "Haryana",
  JH: "Jharkhand",
  JK: "Jammu and Kashmir",
  KA: "Karnataka",
  KL: "Kerala",
  LA: "Ladakh",
  LD: "Lakshadweep",
  MH: "Maharashtra",
  ML: "Meghalaya",
  MN: "Manipur",
  MP: "Madhya Pradesh",
  MZ: "Mizoram",
  NL: "Nagaland",
  OD: "Odisha",
  OR: "Odisha",
  PB: "Punjab",
  PY: "Puducherry",
  RJ: "Rajasthan",
  SK: "Sikkim",
  TG: "Telangana",
  TN: "Tamil Nadu",
  TR: "Tripura",
  TS: "Telangana",
  UK: "Uttarakhand",
  UP: "Uttar Pradesh",
  WB: "West Bengal",
};

/** Only India has a region-code table. Anywhere else the code is left as the source wrote it. */
const REGION_TABLES: Record<string, Record<string, string>> = { IN: IN_STATES };

export function formatJobLocation(location: string | null | undefined): string {
  const raw = (location ?? "").trim();
  if (!raw) return raw;

  const parts = raw.split(",").map((part) => part.trim()).filter((part) => part.length > 0);
  if (parts.length < 2) return raw;

  const trailing = parts[parts.length - 1];
  // Only the lowercased form is rewritten. An uppercased trailing token is either a country code or a US state code
  // ("Austin, TX"), and the two are not distinguishable without a country, so it is left alone.
  if (!/^[a-z]{2}$/.test(trailing)) return raw;

  const countryCode = trailing.toUpperCase();
  const countryName = COUNTRY_CODE_TO_NAME[countryCode];
  if (!countryName) return raw;

  const regionTable = REGION_TABLES[countryCode];
  const out: string[] = [];
  parts.forEach((part, index) => {
    let text = part;
    if (index === parts.length - 1) {
      text = countryName;
    } else if (index > 0 && regionTable && /^[A-Z]{2}$/.test(part) && regionTable[part]) {
      text = regionTable[part];
    }
    if (out.length > 0 && out[out.length - 1].toLowerCase() === text.toLowerCase()) return;
    out.push(text);
  });

  return out.join(", ");
}
