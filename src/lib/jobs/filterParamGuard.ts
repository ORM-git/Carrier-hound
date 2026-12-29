/**
 * A filter parameter the route cannot honour is a 400, never an unfiltered page.
 *
 * Measured live 29 Dec 2026 on the feed: `minSalary=2000000` (the route reads salaryMin/salary_min), `level=mid`
 * (not a level the route knows) and `experience=3-5` were each accepted and ignored, and each answered with the same
 * ids as a request carrying no filter at all. A misspelled or unknown filter therefore looks like a filter that did
 * nothing, or worse like a filter that matched everything - and the reader has no way to tell which.
 *
 * The route already refuses an unknown sourceType with a 400 (UNKNOWN_SOURCE_TYPE) for exactly this reason: "a value
 * outside the three the UI offers is a 400, never a substring OR that quietly matches something else". This module
 * extends that rule to every other filter parameter, using the same error shape.
 *
 * The lists below are the route's contract with its clients. A parameter is allowed only when some route reads it or
 * some client sends it, and feedParamContract.test.ts fails if the request builders start sending a name that is not
 * here - so a new client parameter cannot silently start 400ing a live page.
 */
import { parseExperienceLevels } from "@/lib/jobs/experienceLevels";

/** Parameters that are not filters: paging, sort, identity, diagnostics. Never refused. */
export const NON_FILTER_PARAMS: readonly string[] = [
  "page",
  "pageSize",
  "cursor",
  "limit",
  "sort",
  "sortBy",
  "date",
  "diag",
  "id",
  "ids",
  "q",
  "search",
  "tab",
  "retryNonce",
  "eligibility",
  "countryChosen",
  // Not filters: cache-busting, the demo and tour surfaces, and the diagnostic switches the route tests drive.
  "cb",
  "_cb",
  "city",
  "rung",
  "openTopCard",
  "postDemo",
  "scoreDebug",
  "type",
  "phase",
  "corpus",
  "domain",
  "sz",
  "demo",
  "hidden",
  "resume",
  "from",
  "offer",
  "surface",
  "k",
  "mark",
  "sectiontotal",
  "x",
];

/** Every filter parameter either route reads, or either request builder sends. */
export const KNOWN_FILTER_PARAMS: readonly string[] = [
  "belowFloor",
  "category",
  "company",
  "companyTypesExclude",
  "companyTypesInclude",
  "country",
  "countryCode",
  "country_code",
  "currency",
  "datePosted",
  "eligibility",
  "employmentTypes",
  "excludeCitizenOnly",
  "excludeClearance",
  "excludeSponsorshipNo",
  "excludeCompany",
  "excludeStaffing",
  "excludeTitle",
  "excludedSkills",
  "exp",
  "experience",
  "experienceLevel",
  "includeCompany",
  "industriesExclude",
  "industriesInclude",
  "jobFunctionCategory",
  "jobFunctionPill",
  "jobFunctionSection",
  "jobType",
  "level",
  "location",
  "locations",
  "minSalary",
  "remoteOnly",
  "remotePreference",
  "role",
  "roleTrack",
  "roles",
  "salaryCurrency",
  "salaryMin",
  "salaryMinCurrency",
  "salary_currency",
  "salary_min",
  "sourceType",
  "source_type",
  "workModel",
  "yearsBands",
  "yearsMax",
  "yearsMin",
];

/**
 * The names only the recommended feed reads: its saved-preference spellings. Sending one of these to /api/jobs/search
 * is the typo class this module exists for - `minSalary` is the feed's saved floor and means nothing to search, which
 * reads `salaryMin`, so search refuses it instead of answering an unfiltered page.
 */
export const RECOMMENDED_ONLY_FILTER_PARAMS: readonly string[] = [
  "employmentTypes",
  "experienceLevel",
  "locations",
  "minSalary",
  "remotePreference",
  "role",
  "roles",
];

/** The filter parameters /api/jobs/search reads: everything but the feed's saved-preference spellings. */
export const SEARCH_FILTER_PARAMS: readonly string[] = KNOWN_FILTER_PARAMS.filter(
  (name) => !RECOMMENDED_ONLY_FILTER_PARAMS.includes(name),
);

/** The filter parameters /api/jobs/recommended reads. */
export const RECOMMENDED_FILTER_PARAMS: readonly string[] = KNOWN_FILTER_PARAMS;

/** Query parameters that belong to analytics, not to the product. Never refused. */
const NON_FILTER_PREFIXES: readonly string[] = ["utm_", "_rsc", "__next"];
const NON_FILTER_EXACT: readonly string[] = ["fbclid", "gclid", "msclkid", "ref", "referrer"];

/**
 * The first parameter the route cannot honour, or null when every parameter is one it reads.
 *
 * `known` is the route's own list: a name one route reads and the other does not is unknown to the second, which is
 * the point - `minSalary` is the saved floor on the recommended feed and a typo of `salaryMin` on search.
 */
export function unknownFilterParam(
  params: URLSearchParams | { keys(): Iterable<string> },
  known: readonly string[] = KNOWN_FILTER_PARAMS,
): string | null {
  const allowed = new Set<string>([...known, ...NON_FILTER_PARAMS]);
  for (const key of params.keys()) {
    if (allowed.has(key)) continue;
    if (NON_FILTER_EXACT.includes(key)) continue;
    if (NON_FILTER_PREFIXES.some((prefix) => key.startsWith(prefix))) continue;
    return key;
  }
  return null;
}

/**
 * The level value when the route cannot honour it, or null when it can.
 *
 * `applyExperienceLevelQuery` returns the query unchanged when the value names no level, so a level value the product
 * cannot parse used to answer an unfiltered page while the filter bar showed a level. A real alias such as "mid" is
 * honoured and passes; only a value that names no level at all is refused. "all", "any" and an empty value are the
 * reader asking for no level filter, which is an answer, not a typo.
 */
export function unhonouredLevelValue(raw: string | null | undefined): string | null {
  const value = (raw ?? "").trim();
  if (!value) return null;
  if (/^(all|any)$/i.test(value)) return null;
  if (parseExperienceLevels(value).length > 0) return null;
  return value;
}
