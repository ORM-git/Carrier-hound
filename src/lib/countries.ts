import { isFlagEnabled } from "@/lib/flags/flags";
import { negateClause, splitClause } from "@/lib/jobs/clauseNegation";

/**
 * src/lib/countries.ts
 *
 * Supported country list, code-to-name dictionary, and strict location filter helpers for CareerMonke.
 * Used across JobFilterBar, AllFiltersDrawer, MobileFilterSheet, service.ts, and search/pro routes.
 */

export interface CountryOption {
  code: string;
  name: string;
  label: string;
}

export const SUPPORTED_COUNTRIES: CountryOption[] = [
  { code: "", name: "Worldwide", label: "Worldwide (All Countries)" },
  { code: "US", name: "United States", label: "United States (US)" },
  { code: "GB", name: "United Kingdom", label: "United Kingdom (GB)" },
  { code: "CA", name: "Canada", label: "Canada (CA)" },
  { code: "IN", name: "India", label: "India (IN)" },
  { code: "DE", name: "Germany", label: "Germany (DE)" },
  { code: "FR", name: "France", label: "France (FR)" },
  { code: "NL", name: "Netherlands", label: "Netherlands (NL)" },
  { code: "AU", name: "Australia", label: "Australia (AU)" },
  { code: "ES", name: "Spain", label: "Spain (ES)" },
  { code: "BR", name: "Brazil", label: "Brazil (BR)" },
  { code: "SG", name: "Singapore", label: "Singapore (SG)" },
  { code: "IE", name: "Ireland", label: "Ireland (IE)" },
  { code: "JP", name: "Japan", label: "Japan (JP)" },
  { code: "MX", name: "Mexico", label: "Mexico (MX)" },
  // Owner 2 Dec: countries with live jobs (row 13 matrix, owner export 2 Dec), sorted by live job count. Names from COUNTRY_CODE_TO_NAME.
  { code: "PL", name: "Poland", label: "Poland (PL)" },
  { code: "IL", name: "Israel", label: "Israel (IL)" },
  { code: "SE", name: "Sweden", label: "Sweden (SE)" },
  { code: "IT", name: "Italy", label: "Italy (IT)" },
  { code: "CH", name: "Switzerland", label: "Switzerland (CH)" },
  { code: "PT", name: "Portugal", label: "Portugal (PT)" },
  { code: "FI", name: "Finland", label: "Finland (FI)" },
  { code: "PH", name: "Philippines", label: "Philippines (PH)" },
  { code: "HU", name: "Hungary", label: "Hungary (HU)" },
  { code: "AE", name: "United Arab Emirates", label: "United Arab Emirates (AE)" },
  { code: "BE", name: "Belgium", label: "Belgium (BE)" },
  { code: "RO", name: "Romania", label: "Romania (RO)" },
  { code: "BG", name: "Bulgaria", label: "Bulgaria (BG)" },
  { code: "DK", name: "Denmark", label: "Denmark (DK)" },
  { code: "AT", name: "Austria", label: "Austria (AT)" },
  { code: "EE", name: "Estonia", label: "Estonia (EE)" },
  { code: "GR", name: "Greece", label: "Greece (GR)" },
  { code: "CY", name: "Cyprus", label: "Cyprus (CY)" },
  { code: "CZ", name: "Czechia", label: "Czechia (CZ)" },
  { code: "LU", name: "Luxembourg", label: "Luxembourg (LU)" },
  { code: "LT", name: "Lithuania", label: "Lithuania (LT)" },
  { code: "NO", name: "Norway", label: "Norway (NO)" },
  { code: "NZ", name: "New Zealand", label: "New Zealand (NZ)" },
  { code: "LV", name: "Latvia", label: "Latvia (LV)" },
  { code: "HR", name: "Croatia", label: "Croatia (HR)" },
  { code: "SI", name: "Slovenia", label: "Slovenia (SI)" },
  { code: "SK", name: "Slovakia", label: "Slovakia (SK)" },
  { code: "MT", name: "Malta", label: "Malta (MT)" },
  { code: "KR", name: "South Korea", label: "South Korea (KR)" },
  { code: "CN", name: "China", label: "China (CN)" },
  { code: "VN", name: "Vietnam", label: "Vietnam (VN)" },
  { code: "RS", name: "Serbia", label: "Serbia (RS)" },
  { code: "CO", name: "Colombia", label: "Colombia (CO)" },
  { code: "TW", name: "Taiwan", label: "Taiwan (TW)" },
  { code: "TH", name: "Thailand", label: "Thailand (TH)" },
  { code: "MY", name: "Malaysia", label: "Malaysia (MY)" },
  { code: "CL", name: "Chile", label: "Chile (CL)" },
  { code: "ID", name: "Indonesia", label: "Indonesia (ID)" },
  { code: "CR", name: "Costa Rica", label: "Costa Rica (CR)" },
  { code: "SA", name: "Saudi Arabia", label: "Saudi Arabia (SA)" },
  { code: "AR", name: "Argentina", label: "Argentina (AR)" },
  { code: "TR", name: "Turkey", label: "Turkey (TR)" },
  { code: "EG", name: "Egypt", label: "Egypt (EG)" },
  { code: "ZA", name: "South Africa", label: "South Africa (ZA)" },
  { code: "NA", name: "Namibia", label: "Namibia (NA)" },
  { code: "GE", name: "Georgia", label: "Georgia (GE)" },
  { code: "PE", name: "Peru", label: "Peru (PE)" },
  { code: "UA", name: "Ukraine", label: "Ukraine (UA)" },
  { code: "LK", name: "Sri Lanka", label: "Sri Lanka (LK)" },
  { code: "PK", name: "Pakistan", label: "Pakistan (PK)" },
  { code: "UY", name: "Uruguay", label: "Uruguay (UY)" },
  { code: "PA", name: "Panama", label: "Panama (PA)" },
  { code: "IS", name: "Iceland", label: "Iceland (IS)" },
  { code: "KE", name: "Kenya", label: "Kenya (KE)" },
  { code: "MA", name: "Morocco", label: "Morocco (MA)" },
  { code: "MU", name: "Mauritius", label: "Mauritius (MU)" },
  { code: "NP", name: "Nepal", label: "Nepal (NP)" },
  { code: "PR", name: "Puerto Rico", label: "Puerto Rico (PR)" },
  { code: "UZ", name: "Uzbekistan", label: "Uzbekistan (UZ)" },
];

export const COUNTRY_CODE_TO_NAME: Record<string, string> = {
  US: "United States",
  GB: "United Kingdom",
  CA: "Canada",
  IN: "India",
  DE: "Germany",
  FR: "France",
  NL: "Netherlands",
  AU: "Australia",
  ES: "Spain",
  BR: "Brazil",
  SG: "Singapore",
  IE: "Ireland",
  JP: "Japan",
  MX: "Mexico",
  // Extended ISO mappings
  CH: "Switzerland",
  SE: "Sweden",
  IT: "Italy",
  PL: "Poland",
  IL: "Israel",
  AE: "United Arab Emirates",
  AT: "Austria",
  DK: "Denmark",
  NO: "Norway",
  FI: "Finland",
  NZ: "New Zealand",
  PT: "Portugal",
  PH: "Philippines",
  BE: "Belgium",
  BG: "Bulgaria",
  HR: "Croatia",
  CY: "Cyprus",
  CZ: "Czechia",
  EE: "Estonia",
  GR: "Greece",
  HU: "Hungary",
  LV: "Latvia",
  LT: "Lithuania",
  LU: "Luxembourg",
  MT: "Malta",
  RO: "Romania",
  SK: "Slovakia",
  SI: "Slovenia",
  // Row 13: countries with live jobs added to the dropdown (owner ask 3 Dec).
  KR: "South Korea",
  CN: "China",
  VN: "Vietnam",
  RS: "Serbia",
  CO: "Colombia",
  TW: "Taiwan",
  TH: "Thailand",
  MY: "Malaysia",
  CL: "Chile",
  ID: "Indonesia",
  CR: "Costa Rica",
  SA: "Saudi Arabia",
  AR: "Argentina",
  TR: "Turkey",
  EG: "Egypt",
  ZA: "South Africa",
  NA: "Namibia",
  GE: "Georgia",
  PE: "Peru",
  UA: "Ukraine",
  LK: "Sri Lanka",
  PK: "Pakistan",
  UY: "Uruguay",
  PA: "Panama",
  IS: "Iceland",
  KE: "Kenya",
  MA: "Morocco",
  MU: "Mauritius",
  NP: "Nepal",
  PR: "Puerto Rico",
  UZ: "Uzbekistan",
  // Owner report 11 Dec: live rows whose only country signal is the location text ("Remote - Nicaragua") read as
  // remote-anywhere because the name was not in this table, so they were served to a Country: IN reader. Names that
  // appear in live locations and were missing.
  NI: "Nicaragua",
  HN: "Honduras",
  EC: "Ecuador",
  MD: "Moldova",
  KZ: "Kazakhstan",
  AL: "Albania",
  MK: "North Macedonia",
  HK: "Hong Kong",
};

/**
 * Country names that are not the canonical name above but name the same country. Used where a location string is
 * matched against countries (eligibility): "Czech Republic" is the same country as Czechia, and a job that says so
 * was treated as having no country at all.
 */
export const COUNTRY_NAME_ALIASES: Record<string, string> = {
  "czech republic": "CZ",
  "united states of america": "US",
  "great britain": "GB",
  "south korea": "KR",
  "republic of korea": "KR",
  holland: "NL",
  "uae": "AE",
  "viet nam": "VN",
};

/**
 * Returns the full country name for a given 2-letter ISO country code.
 */
export function getCountryName(countryCode?: string | null): string | null {
  if (!countryCode) return null;
  const upper = countryCode.trim().toUpperCase();
  if (upper === COUNTRY_REMOTE_ANYWHERE_CODE) return null;
  return COUNTRY_CODE_TO_NAME[upper] || null;
}

/**
 * Builds the PostgREST .or() filter clause for a given country code,
 * applying strict exclusions for known false positives:
 * - "IN": matches "India" but excludes "Indiana"
 * - "MX": matches "Mexico" but excludes "New Mexico"
 */
/**
 * Owner flag (strict "true"): a country search constrains jobs to the picked country codes plus the
 * reserved XX remote-anywhere sentinel, instead of the historical OR of the code and a location-text match.
 * ON = country_code.in.(<codes>,XX): ingest writes XX for a bare or region-only remote, so remote-anywhere
 * rows still match every country search, while a null country_code matches nothing and no location text is
 * compared. OFF = today's clause, byte for byte. ON only reaches countries in COUNTRY_EQUALITY_SAFE_CODES;
 * every other country keeps today's clause even with the flag on.
 */
export const COUNTRY_EQUALITY_FLAG = "CM_COUNTRY_EQUALITY_ONLY";

/**
 * The one reader for that flag. Callers that have a runtime env object (route handlers reading cfEnv)
 * resolve the value with getRuntimeEnv and pass it in; everything else gets process.env by default, which
 * is what isFlagEnabled falls back to. One constant, one rule, no literal duplicated at a call site.
 */
export function countryEqualityOnly(env?: Record<string, string | undefined>): boolean {
  return isFlagEnabled(COUNTRY_EQUALITY_FLAG, env);
}

/**
 * The countries where the country rule may reach equality. Everything outside this list keeps the historical
 * location-text clause: the rule can only take a country as far as the miss share somebody measured, and
 * adding a code here is a measurement, not a preference.
 *
 * Two measurements of that share exist, and they disagree on magnitude while agreeing on the set. The share
 * is how much of a country's matches the location-text branch adds beyond country_code equality.
 *   - 13 Dec, measured by the agent on the live table (active, 679,502 rows):
 *     US 0.33%, IN 0.62%, AE 1.77%, GB 2.80%, AU 3.58%.
 *   - Earlier run, same corpus, instrument not in this repo and not recoverable:
 *     US 0.71%, IN 0.75%, AE 1.84%, GB 3.25%, DE 3.67%, CA 4.98%, SG 5.82%, AU 11.40%.
 * The ordering and the three lowest are the same either way, which is why the set is these three. The older
 * figures are two to three times larger and were NOT contradicted by a re-run of their own instrument; if
 * someone finds them later, they are the superseded set, not the correct one.
 *
 * Measure this on `jobs`, never on `jobs_public`: the public view blanks `location`, so every active row
 * reads location = '' through it and the text branch measures exactly zero - by construction, not because
 * the clause does nothing. A measurement taken on the view "proves" the equality change is free.
 */
export const COUNTRY_EQUALITY_SAFE_CODES = ["US", "IN", "AE"] as const;

const COUNTRY_EQUALITY_SAFE = new Set<string>(COUNTRY_EQUALITY_SAFE_CODES);

/**
 * The one predicate every clause builder asks: the flag is on, there is at least one code, none of them
 * blank, and every code asked for is in the measured-safe set. A mixed list keeps the historical clause for
 * all of it - the equality rule is also what lets the saved-country read split into two indexable arms, so
 * half-equality would mean a third query shape for no measured gain.
 */
export function countryEqualityApplies(codes: string[], equalityOnly: boolean): boolean {
  if (!equalityOnly || codes.length === 0) return false;
  const norm = codes.map((c) => (c ?? "").trim().toUpperCase());
  if (norm.some((c) => c === "")) return false;
  return norm.every((c) => COUNTRY_EQUALITY_SAFE.has(c));
}

/**
 * Owner rule (9 Dec): a job that is remote and names no country is remote anywhere and shows for EVERY
 * country search. XX is the ISO 3166-1 user-assigned code, so it can never collide with a real country, and
 * it must never be rendered as one - use displayCountryCode()/displayCountry() on any display path.
 * A NULL country_code keeps its old meaning: we could not resolve the country at all.
 */
export const COUNTRY_REMOTE_ANYWHERE_CODE = "XX";

export function isRemoteAnywhereCode(code?: string | null): boolean {
  return (code ?? "").trim().toUpperCase() === COUNTRY_REMOTE_ANYWHERE_CODE;
}

/**
 * The remote-anywhere sentinels as a list, for a clause that has to name them.
 *
 * XX is the one this file owns (COUNTRY_REMOTE_ANYWHERE_CODE). The other three are the values ingest writes when a
 * source says "remote, anywhere" without naming a country: UNKNOWN for an unresolvable source, ALL and WW for the
 * worldwide spellings. They are here rather than in a predicate so the sentinel has one definition, which is what
 * countryClauseScan.test.ts exists to enforce.
 */
export const REMOTE_ANYWHERE_SENTINEL_CODES = [COUNTRY_REMOTE_ANYWHERE_CODE, "UNKNOWN", "ALL", "WW"] as const;

/**
 * The "no known country" arm of the eligibility rule, as a PostgREST clause: a null column, or one of the sentinels.
 *
 * `country_code.is.null` alone is not the JS rule - the sentinels are values, not nulls, so a remote row carrying one
 * was dropped by a clause that said "is null" while the authority kept it. The arm is written here because only this
 * module may spell a country clause; eligibilityPredicate.ts calls it.
 */
export function noKnownCountryClause(): string {
  return `or(country_code.is.null,country_code.in.(${REMOTE_ANYWHERE_SENTINEL_CODES.join(",")}))`;
}

/**
 * The remote arm of an explicit country pick (29 Dec 2026).
 *
 * Owner rule, 9 Dec: a job that is remote and names no country is remote anywhere and shows for EVERY country
 * search. The sentinel list is how ingest says "remote, no country", and a NULL country_code is how it says "we could
 * not resolve one" - both are the absence the rule is about, and both belong in every country search.
 *
 * What this arm does NOT do, deliberately: a remote row that asserts a real country (country_code DE, say) stays out
 * of an India search. That row names a country, so it is not the absence the 9 Dec rule covers, and on this corpus a
 * country on a remote row is a restriction signal everywhere else the code reads it - eligibility's own step 3, the
 * "Remote - US" location tail, and remote_eligibility = country_restricted. Putting those rows in every country's
 * strict set would be a different rule, and it needs the owner's sign-off and a measurement, not an inference from
 * the sentinel.
 *
 * The defect this closes is narrow and real: the JS authority (isJobEligible step 3) already admits a remote row
 * with no known country, while the pick's clause matched only the sentinel CODES - so a bare "Remote" row stored
 * with a NULL country_code was dropped by the read before the authority ever saw it. Clause and authority disagreed,
 * and the clause was the half that was wrong.
 *
 * Written here, once, because this module is the only place allowed to spell a country clause, and the complement in
 * explicitCountryExclusion has to be able to leave it alone.
 */
export const EXPLICIT_COUNTRY_REMOTE_ARM = `and(remote.eq.true,${noKnownCountryClause()})`;

/** A country code that is safe to render: "" for the remote-anywhere sentinel and for anything blank. */
export function displayCountryCode(code?: string | null): string {
  const c = (code ?? "").trim().toUpperCase();
  return !c || isRemoteAnywhereCode(c) ? "" : c;
}

/** What to render for a job's country: a real code if it has one, else its stored country text, never the sentinel. */
export function displayCountry(code?: string | null, country?: string | null): string {
  return displayCountryCode(code) || (country ?? "");
}

/** The remote/worldwide half of the saved-countries clause when the country rule is on: boolean columns only, no location text. */
export const SAVED_COUNTRY_REMOTE_BOOLEAN_CLAUSES = [
  "remote.eq.true",
  "remote_scope.eq.worldwide",
  "remote_eligibility.eq.worldwide",
] as const;

/**
 * The remote ARM of the saved-countries split, as the single equality that matches its rows.
 *
 * The historical form (SAVED_COUNTRY_REMOTE_BOOLEAN_CLAUSES above) reads `remote = true OR remote_scope =
 * 'worldwide' OR remote_eligibility = 'worldwide'`, and on the active corpus the last two terms add nothing:
 * remote_scope holds only onsite / remote / hybrid, with zero rows at 'worldwide', and all 381 rows with
 * remote_eligibility = 'worldwide' already have remote = true. What the OR costs is real and measured warm on
 * production, alternating runs over the same filters: 563ms and 545ms in the OR form against 184ms and 227ms as
 * the equality, same top plan node, same 28,118 rows examined, same 1,000 rows returned. The arm is therefore
 * written as the equality it means (owner, 16 Dec).
 *
 * The single or() path keeps the historical clause: it is not the measured read, and it matches exactly the same
 * rows today, so narrowing it is a separate change with its own evidence. Two things bring the removed terms
 * back: a writer storing remote_scope = 'worldwide' or 'any', or remote_eligibility = 'worldwide', on a row whose
 * remote is not true. That is what jobs_remote_arm_equivalence in the reconciliation suite watches, so the arm is
 * widened deliberately the moment such a row exists instead of dropping it quietly.
 *
 * Do not read remote_scope = 'remote' as an independent signal here: it and remote = true are the same 87,478
 * rows, so one of the two is derived from the other. Nothing in this file or the feed may lean on it as a second
 * opinion.
 */
export const SAVED_COUNTRY_REMOTE_ARM_CLAUSE = "remote.eq.true";

/** The remote/worldwide half of the saved-countries clause; a country restriction never stands alone. */
export const SAVED_COUNTRY_REMOTE_CLAUSES = [
  "remote.eq.true",
  "remote_scope.eq.worldwide",
  "remote_eligibility.eq.worldwide",
  "location.ilike.%remote%",
  "location.ilike.%worldwide%",
] as const;

/**
 * The saved-countries superset as ONE or() string, or null when there is nothing to restrict. With the
 * equality flag on the country half is a single in-list; off, it is one clause per country. This string is
 * hand-built, so it is built here once and pinned by a test rather than assembled inside the route.
 */
export function savedCountriesOrClause(codes: string[], equalityOnly: boolean): string | null {
  if (codes.length === 0) return null;
  if (countryEqualityApplies(codes, equalityOnly)) {
    // The saved countries plus the remote-anywhere sentinel in ONE in-list, plus the boolean remote/worldwide
    // flags. No location text anywhere.
    return [
      `country_code.in.(${[...codes, COUNTRY_REMOTE_ANYWHERE_CODE].join(",")})`,
      ...SAVED_COUNTRY_REMOTE_BOOLEAN_CLAUSES,
    ].join(",");
  }
  const countryClauses = codes.map((c) => getCountryFilterClause(c)).filter(Boolean) as string[];
  if (countryClauses.length === 0) return null;
  return [...countryClauses, ...SAVED_COUNTRY_REMOTE_CLAUSES].join(",");
}

/**
 * The same saved-countries superset, as two ordered reads instead of one OR.
 *
 * The single or() above cannot be served by an index: its country half is an equality and its remote
 * half is three boolean columns with no index, so the planner gives up and seq-scans the visible table
 * (measured on jobs_public 12 Dec: 873-1613 ms, Seq Scan, 642,459 rows removed for a 1,000-row pool).
 * Split into a country arm the composite index on (country_code, job_type, posted_at, id) serves in list
 * order, and a remote arm, each read with its own ORDER BY ... LIMIT, the two merge in the caller.
 *
 * The arms overlap by construction: a remote job that also carries a saved country code satisfies both.
 * A caller that merges them must dedupe by id (see mergePoolArms), or the pool carries that card twice.
 *
 * Only the equality rule has a country arm worth indexing. With the rule off - or with any saved code
 * outside COUNTRY_EQUALITY_SAFE_CODES - the country half is a case-insensitive location match, no index
 * serves it, and the caller keeps the single or().
 */
export function savedCountriesSplitArms(codes: string[], equalityOnly: boolean): { countryCodes: string[]; remoteClause: string } | null {
  if (!countryEqualityApplies(codes, equalityOnly)) return null;
  return {
    countryCodes: [...codes, COUNTRY_REMOTE_ANYWHERE_CODE],
    // The equality, not the three-term OR: see SAVED_COUNTRY_REMOTE_ARM_CLAUSE for why and for what
    // brings the removed terms back.
    remoteClause: SAVED_COUNTRY_REMOTE_ARM_CLAUSE,
  };
}

/**
 * The exact complement of an explicit country pick (owner, 16 Dec, via main).
 *
 * The other-countries rung of the feed serves the rows the reader's own country filter never served, which means the
 * rows that do NOT match the clause above - so the negation has to be the exact complement of whatever shape
 * explicitCountryConstraint chose, and it has to be written HERE, beside it. This module is the only place allowed to
 * spell a country clause (countryClauseScan.test.ts enforces that); a negation written anywhere else is a second
 * spelling that can disagree with the first, and a country clause that is subtly wrong is a filter that looks right and
 * matches the wrong rows.
 *
 * Null when the clause is a shape with no complement this can express, which the caller reads as "leave the rung as it
 * was" rather than as "exclude nothing in particular".
 */
/**
 * The saved-countries split, cut once more by eligibility membership.
 *
 * Why this exists (27 Dec 2026). The eligibility prefilter is an OR that carries
 * `remote_eligibility.eq.worldwide` and a set of leading-wildcard location ILIKEs, and no index serves it, so a read
 * that ANDs it onto the country arm cannot be driven from the country index and walks the table instead. It cannot
 * simply be dropped either: it is applied BEFORE the LIMIT, so dropping it fills the window with ineligible rows and
 * evicts eligible ones (measured on the production corpus: 1000 eligible rows in a 1000-row window with it, 808
 * without, 192 ids differing each way and every lost row eligible).
 *
 * It CAN be split. `eligibilityOrFilter` carries `country_code.eq.<c>` for every eligibility code, which makes the
 * prefilter a tautology on the codes half of this in-list: on those rows, dropping it cannot change a row by
 * construction rather than by sample. Only the remaining codes (the remote-anywhere sentinels, in practice) still need
 * it. The two in-lists partition the one in-list, so a caller that merges the two reads gets exactly the rows the
 * single read returned, and the large half is index-served.
 *
 * The two code sets come from different normalisers at the call site, so they are intersected here rather than
 * assumed equal: a code present in one and not the other goes down the arm that keeps the prefilter, which costs
 * speed and never rows. Null when the equality rule does not apply, or when either half would be empty - an empty
 * in-list is not a partition, and the caller reads null as "keep the single arm".
 */
export function savedCountriesEligibilityArms(
  codes: string[],
  eligibilityCodes: readonly string[],
  equalityOnly: boolean,
): { codes: string[]; sentinels: string[] } | null {
  const split = savedCountriesSplitArms(codes, equalityOnly);
  if (!split) return null;
  const eligible = new Set(eligibilityCodes.map((code) => (code || "").trim().toUpperCase()).filter(Boolean));
  const codeArm = split.countryCodes.filter((code) => eligible.has(code.trim().toUpperCase()));
  const sentinelArm = split.countryCodes.filter((code) => !eligible.has(code.trim().toUpperCase()));
  if (codeArm.length === 0 || sentinelArm.length === 0) return null;
  return { codes: codeArm, sentinels: sentinelArm };
}

/**
 * The explicit-country pick, cut by eligibility membership (row 656, 2 Jan 2027).
 *
 * The picked clause with the country rule on is `country_code.in.(<codes>,XX),<remote arm>` - a disjunction, so the
 * eligibility prefilter ANDed onto it cannot be driven from the country index: `eligibilityOrFilter` carries
 * `remote_eligibility.eq.worldwide` and leading-wildcard location ILIKEs, and no index serves those, so the planner
 * walks the table instead of reading the country.
 *
 * It can be split the same way the saved-country arm is (savedCountriesEligibilityArms). On the rows whose country_code
 * is the picked code the prefilter is a tautology - eligibilityOrFilter carries `country_code.eq.<code>` for every
 * eligibility code - so that half is read as the code alone, with no OR at all, and the composite country index serves
 * it. The XX and remote-anywhere half keeps the prefilter, because there it is doing real work: the sentinel rows are
 * admitted by remote scope, not by the reader's own code.
 *
 * Null when the split would not be the same set of rows: the country rule off (no equality shape to split), no picked
 * code, or a picked code the reader is not eligible for (the tautology argument does not hold, so the prefilter stays).
 */
export function explicitCountryEligibilityArms(
  codes: string[],
  eligibilityCodes: readonly string[],
  equalityOnly: boolean,
): { countryCodes: string[]; remoteClause: string } | null {
  if (!countryEqualityApplies(codes, equalityOnly)) return null;
  const picked = codes.map((code) => (code ?? "").trim().toUpperCase()).filter(Boolean);
  if (picked.length === 0) return null;
  const eligible = new Set(eligibilityCodes.map((code) => (code ?? "").trim().toUpperCase()).filter(Boolean));
  if (!picked.every((code) => eligible.has(code))) return null;
  return {
    countryCodes: picked,
    // The other half of the picked clause: the remote-anywhere sentinel, and the remote arm beside it.
    remoteClause: `country_code.eq.${COUNTRY_REMOTE_ANYWHERE_CODE},${EXPLICIT_COUNTRY_REMOTE_ARM}`,
  };
}

export function explicitCountryExclusion(codes: string[], raw: string, equalityOnly: boolean): string | null {
  // The complement of the COUNTRY half, never of the whole clause (29 Dec 2026). The clause now carries the remote
  // arm, and the rung that asks for this complement - the other-countries tier - requires remote on its own, so
  // negating the arm as well would exclude every row it was meant to serve and answer nothing at all. This is the
  // same split savedCountriesCountryExclusion makes, for the same reason.
  // NO NULL ARM ON THE TWO ARMED BRANCHES (30 Dec 2026, reviewer). The strict clause this complements is
  // `explicitCountryConstraint`'s: the picked codes OR the remote-anywhere sentinel, AND the 29 Dec remote arm, which
  // already serves a REMOTE row that names no country (`and(remote.eq.true, or(country_code.is.null, ...))`). So an arm
  // here rescues nothing and double-serves: the remote NULL-country row is already strict-served, and a NULL-country row
  // that is not remote can never pass the rung's own `remote.eq.true` scope. Measured on the production pair in
  // rungNullComplement.test.ts; the arm below survives only on the branch whose strict read is a bare equality.
  if (countryEqualityApplies(codes, equalityOnly)) {
    return `country_code.not.in.(${[...codes, COUNTRY_REMOTE_ANYWHERE_CODE].join(",")})`;
  }
  const ors = codes.map((c) => getCountryFilterClause(c)).filter(Boolean) as string[];
  if (ors.length > 0) return negateClause(ors.join(","));
  // This branch's strict read is `query.eq("country_code", code)` - no remote arm - so a remote row with a NULL country
  // is in neither set without the NULL arm, and the rung's scope admits it. Here the arm is the row, not a symmetry.
  return `country_code.not.eq.${raw.toUpperCase()},country_code.is.null`;
}

/**
 * The complement of the COUNTRY ARM of the saved-countries clause, which is what "the feed leaves the country" means.
 *
 * Deliberately not the complement of the whole clause: that clause also admits worldwide-remote rows through
 * `remote.eq.true`, and a caller that negated all of it while requiring remote would answer nothing at all. Only the
 * equality form gives the country half an in-list to negate; with the country rule off that half is a set of location
 * spellings, so this returns null and the caller keeps the behaviour it had.
 */
export function savedCountriesCountryExclusion(codes: string[], equalityOnly: boolean): string | null {
  const clause = savedCountriesOrClause(codes, equalityOnly);
  const inList = clause ? splitClause(clause).find((item) => item.startsWith("country_code.in.")) : undefined;
  // No NULL arm: the saved-countries clause this complements carries the remote arm too, so a remote NULL-country row
  // is already strict-served and an arm would serve it twice (the same measurement as explicitCountryExclusion).
  return inList ? inList.replace(/^country_code\.in\./, "country_code.not.in.") : null;
}

export type ExplicitCountryConstraint =
  | { kind: "or"; expr: string }
  | { kind: "eq"; code: string };

/**
 * An explicit country pick. With the country rule on: country_code in the picked codes OR no country at all.
 * Otherwise the historical clause, or equality when the text resolves to no country name.
 */
export function explicitCountryConstraint(codes: string[], raw: string, equalityOnly: boolean): ExplicitCountryConstraint {
  if (countryEqualityApplies(codes, equalityOnly)) {
    return {
      kind: "or",
      expr: `country_code.in.(${[...codes, COUNTRY_REMOTE_ANYWHERE_CODE].join(",")}),${EXPLICIT_COUNTRY_REMOTE_ARM}`,
    };
  }
  const ors = codes.map((c) => getCountryFilterClause(c)).filter(Boolean) as string[];
  if (ors.length > 0) return { kind: "or", expr: [...ors, EXPLICIT_COUNTRY_REMOTE_ARM].join(",") };
  return { kind: "eq", code: raw.toUpperCase() };
}

export type CountryFilter = { kind: "or"; expr: string } | { kind: "eq"; code: string };

/**
 * How a single-country search should constrain jobs. The equality form is the shape the partial composite
 * index on (country_code, job_type, posted_at, id) can serve; the OR form cannot be served by it, because
 * its second branch is an unindexed location ILIKE.
 */
export function countryFilter(countryCode: string, equalityOnly: boolean): CountryFilter {
  const normalized = countryCode.trim().toUpperCase();
  if (!normalized) return { kind: "eq", code: normalized };
  if (countryEqualityApplies([normalized], equalityOnly)) {
    // The picked country plus the remote-anywhere sentinel, as one in-list: both halves are equality, so the
    // composite country index can serve them (measured 3.9k buffers vs 21k for an OR with IS NULL).
    return {
      kind: "or",
      expr: `country_code.in.(${normalized},${COUNTRY_REMOTE_ANYWHERE_CODE}),${EXPLICIT_COUNTRY_REMOTE_ARM}`,
    };
  }
  const orExpr = getCountryFilterClause(normalized);
  return orExpr ? { kind: "or", expr: `${orExpr},${EXPLICIT_COUNTRY_REMOTE_ARM}` } : { kind: "eq", code: normalized };
}

/**
 * The code-only arm of the country rule: `country_code.eq.<CODE>` and nothing else.
 *
 * getCountryFilterClause is the pool filter - it also narrows on location text so "India" cannot mean Indiana.
 * The eligibility predicate expresses a different rule and must not inherit that narrowing: a row whose
 * country_code says IN is eligible for an India reader whether or not its location text repeats the name. This
 * variant exists so that rule still lives here, in the one module allowed to spell a country clause, instead of
 * being written by hand in eligibilityPredicate.ts (countryClauseScan.test.ts enforces that).
 */
export function getCountryCodeClause(countryCode: string): string | null {
  const code = (countryCode || "").trim().toUpperCase();
  return code ? `country_code.eq.${code}` : null;
}

/** The code, or no code at all: for a place whose own country rules out a job coded to another one (the radar's cities). */
export function countryCodeOrNoneClause(countryCode: string): string | null {
  const clause = getCountryCodeClause(countryCode);
  return clause ? `country_code.is.null,${clause}` : null;
}

export function getCountryFilterClause(countryCode: string): string | null {
  const code = countryCode.trim().toUpperCase();
  const countryName = COUNTRY_CODE_TO_NAME[code];
  if (!countryName) return null;

  if (code === "IN") {
    return "country_code.eq.IN,and(location.ilike.%India%,location.not.ilike.%Indiana%)";
  }
  if (code === "MX") {
    return "country_code.eq.MX,and(location.ilike.%Mexico%,location.not.ilike.%New Mexico%)";
  }
  if (code === "GE") {
    return "country_code.eq.GE,and(location.ilike.%Georgia%,location.not.ilike.%USA%,location.not.ilike.%United States%)";
  }
  return `country_code.eq.${code},location.ilike.%${countryName}%`;
}

/**
 * Matches a job against a selected country code, supporting strict text fallback:
 * - Direct match: jobCountry === targetCode
 * - Text fallback: location contains country name
 * - Strict exclusions: "Indiana" is not "India", "New Mexico" is not "Mexico"
 */
export function matchCountryWithStrictFallback(
  jobCountry: string | null | undefined,
  jobLocation: string | null | undefined,
  selectedCountryCode: string
): boolean {
  if (!selectedCountryCode || selectedCountryCode.toLowerCase() === "all") return true;
  const targetCode = selectedCountryCode.trim().toUpperCase();
  const c = (jobCountry || "").trim().toUpperCase();
  if (c && c !== "UNKNOWN" && c === targetCode) {
    return true;
  }
  const countryName = COUNTRY_CODE_TO_NAME[targetCode]?.toLowerCase();
  if (!countryName) return false;

  const loc = (jobLocation || "").toLowerCase();
  if (targetCode === "IN") {
    return loc.includes("india") && !loc.includes("indiana");
  }
  if (targetCode === "MX") {
    return loc.includes("mexico") && !loc.includes("new mexico");
  }
  if (targetCode === "GE") {
    return loc.includes("georgia") && !loc.includes("usa") && !loc.includes("united states");
  }
  return loc.includes(countryName);
}

export {
  normalizeUserCountries,
  isJobEligible,
  applyEligibilityFilter,
} from "./jobs/eligibility";
export type {
  NormalizedUserCountries,
  JobEligibilityRecord,
} from "./jobs/eligibility";
