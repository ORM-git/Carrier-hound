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

/**
 * Parameters that are not filters. Never refused, and never honoured by a route either - which is the whole reason
 * they are listed separately. Two groups, because "not a filter" is two different facts:
 *
 * 1. Address-bar aliases. /jobs writes these into its own URL, reads them back and translates them before it calls a
 *    route: `city` -> `location` (page.tsx:1358), `type` -> `jobType` (:1360), `remote` -> `remoteOnly` (:1356),
 *    `years` -> `yearsMin`/`yearsMax` (yearsFromUrlParam). No route reads any of them. Listing them as known would
 *    wave through a name the API ignores - the hole this module exists to close - so they are allowed here instead,
 *    which is what keeps a page that forwards its own address bar from being answered with a 400. A saved bookmark,
 *    a shared link or a forwarded URL carries them too, and none of those is the page.
 * 2. Diagnostics, paging, sort, identity and cache-busting: names the product never filters on.
 */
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
  // Address-bar state the page writes and reads itself, never a filter it sends to the API: the phone filter sheet
  // writes /jobs?remote=true&workModel=remote, and the sort and experience controls write `sort` and `years`.
  //
  // A compatibility net for URLs this code does not produce, NOT the fix for the two spellings. The client is being
  // changed to write one spelling per filter, and that is the source fix; these entries stay anyway. This guard runs
  // on the two API routes only, and the page translates its own address-bar state before it calls them (it reads
  // `remote` and sends `remoteOnly`), so the page cannot reach this list with these names today. A saved bookmark, a
  // shared link or a forwarded URL can, once a caller starts forwarding its parameters straight through, and a guard
  // that refused them would answer a reader's own saved link with a 400. Do not trim this list later on the grounds
  // that the page no longer writes these names: the page is not the only thing that produces a URL.
  "remote",
  "years",
];

/**
 * Names the routes used to honour and no longer do. Ignored rather than refused: a reader's old bookmark or a
 * forwarded link is answered with a page, not a 400. Append-only, and every entry names the date it stopped being
 * honoured and why.
 *
 * Audit, 29 Dec 2026: every parameter either route has read in its whole git history was compared against what it
 * reads today. The search route has dropped nothing it ever read. One name on the recommended feed is no longer read
 * by the route: `scoreDebug`, added 15 Dec 2026 (4d7608842) and closed to the public the same day (12db09df4), when
 * the read moved into src/lib/jobs/scoreDebugGate.ts. The feed ignores it; the debug gate still honours it for an
 * operator who sets CM_SCORE_DEBUG. Nothing else was found, and nothing here is inferred from a name's shape.
 */
export const RETIRED_FILTER_PARAMS: readonly { name: string; stoppedOn: string; reason: string }[] = [
  {
    name: "scoreDebug",
    stoppedOn: "2026-12-15",
    reason: "the read moved to src/lib/jobs/scoreDebugGate.ts; the feed route no longer reads it, so it filters nothing",
  },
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

/**
 * Analytics identifiers a mail client, an ad platform or a social app appends to a link. Never refused, never honoured.
 *
 * These are the names this code has seen in real circulation: Mailchimp's `mc_cid`/`mc_eid`, Marketo's `mkt_tok`,
 * Instagram's `igshid`/`igsh`, the click ids of TikTok, Twitter/X, Google Ads' newer `gbraid`/`wbraid`, Yahoo, Amazon,
 * Microsoft's `msclkid`, plus Google Analytics' own `_ga`/`_gl` and the affiliate networks' `irclickid`, `epik`,
 * `oly_enc_id` and `wickedid`.
 *
 * The reason they are here rather than refused: this module's own words are that a guard which answers a reader's own
 * saved link with a 400 is worse than one that ignores a name it does not know. A tracking identifier is not a filter
 * and cannot be misspelled into one - there is no filter it was meant to be - so the misspelling rule does not reach
 * it. Refusing one would turn every campaign link, newsletter and shared post into an error card.
 *
 * `_ga` and `_gl` are listed one by one on purpose. A bare `_` prefix would swallow any future name starting with an
 * underscore, which is how a real parameter would be lost rather than refused - the opposite mistake, and a silent
 * one. If a new analytics name arrives, add the name.
 */
const NON_FILTER_EXACT: readonly string[] = [
  "fbclid",
  "gclid",
  "msclkid",
  "ref",
  "referrer",
  // Mail and marketing platforms.
  "mc_cid",
  "mc_eid",
  "mkt_tok",
  // Social apps.
  "igshid",
  "igsh",
  "twclid",
  "ttclid",
  // Google Ads' newer click ids.
  "gbraid",
  "wbraid",
  "yclid",
  // Analytics and affiliate networks.
  "_ga",
  "_gl",
  "s_kwcid",
  "irclickid",
  "epik",
  "oly_enc_id",
  "wickedid",
];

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
  const allowed = new Set<string>([
    ...known,
    ...NON_FILTER_PARAMS,
    ...RETIRED_FILTER_PARAMS.map((retired) => retired.name),
  ]);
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
