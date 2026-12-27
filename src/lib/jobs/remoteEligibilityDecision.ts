/**
 * Remote-eligibility decision for ingestion (checklist #19). Mirrors, rule for rule and in the same
 * order, the single decision code in supabase/migrations/20261001_filter_upgrades.sql section 7 that
 * backfills remote_eligibility and eligible_countries together. The migration backfilled existing
 * rows once; this module is the ingestion writer the checklist found missing, so new rows get the
 * same decision at write time instead of waiting for a repair pass.
 *
 * Semantics (unchanged from the migration):
 * - A non-remote job is unknown with no eligible countries.
 * - Region phrases (Europe, EMEA, APAC, LATAM, Asia) stay unknown: not reliably mappable.
 * - Explicit US / India restrictions map to country_restricted with [US] / [IN].
 * - Genuine worldwide needs explicit worldwide evidence and no country/region qualifier.
 * - Any other explicit country code maps to country_restricted with that code.
 * - Plain "Remote" alone is unknown, never worldwide (#857: unknown, not worldwide).
 *
 * Word boundaries: the SQL uses \y; these patterns use the same ASCII [a-z0-9_] word-char
 * convention established in experienceLevels.ts, identical for every keyword here.
 */

export type RemoteEligibility = "unknown" | "country_restricted" | "worldwide";

export interface RemoteEligibilityDecision {
  /** Decision codes 1-7, same numbering as the migration CASE. */
  code: 1 | 2 | 3 | 4 | 5 | 6 | 7;
  remote_eligibility: RemoteEligibility;
  eligible_countries: string[];
}

const W = "a-z0-9_";
const word = (alt: string) => new RegExp(`(?<![${W}])(?:${alt})(?![${W}])`, "i");

const REGION_RE = word("europe|emea|apac|latam|asia");
const US_ONLY_RE = word("us only|usa only|united states only");
const US_NAME_RE = word("united states|usa");
const US_EXCLUDE_RE = word("not accepted|ineligible|only");
const US_ANYWHERE_RE = word("anywhere in the us|anywhere in the usa");
const INDIA_RE = word("india only|anywhere in india");
const WORLDWIDE_RE = word("worldwide|anywhere in the world|work from anywhere");
const WORLDWIDE_EXCLUDE_RE = word("only|us|usa|united states|uk|canada|europe|emea|apac|latam|asia|india|germany");

export function remoteEligibilityDecision(job: {
  location?: string | null;
  country?: string | null;
  country_code?: string | null;
  remote?: boolean | null;
  remote_scope?: string | null;
}): RemoteEligibilityDecision {
  const location = job.location || "";
  const country = (job.country || "").trim();
  const countryCode = (job.country_code || "").trim();
  const scope = job.remote_scope || (job.remote ? "remote" : "onsite");

  // 1. Non-remote -> unknown, empty
  if (scope !== "remote") {
    return { code: 1, remote_eligibility: "unknown", eligible_countries: [] };
  }
  // 2. Region phrases stay unknown unless mapped reliably
  if (REGION_RE.test(location)) {
    return { code: 2, remote_eligibility: "unknown", eligible_countries: [] };
  }
  // 3. Explicit US restrictions (including US Remote with worldwide exclusion)
  if (
    US_ONLY_RE.test(location) ||
    (US_NAME_RE.test(location) && US_EXCLUDE_RE.test(location)) ||
    US_ANYWHERE_RE.test(location) ||
    /^united states$/i.test(country) ||
    countryCode === "US"
  ) {
    return { code: 3, remote_eligibility: "country_restricted", eligible_countries: ["US"] };
  }
  // 4. Explicit India restrictions
  if (/^india$/i.test(country) || countryCode === "IN" || INDIA_RE.test(location)) {
    return { code: 4, remote_eligibility: "country_restricted", eligible_countries: ["IN"] };
  }
  // 5. Genuine worldwide: explicit worldwide evidence without country/region qualifiers
  if (WORLDWIDE_RE.test(location) && !WORLDWIDE_EXCLUDE_RE.test(location)) {
    return { code: 5, remote_eligibility: "worldwide", eligible_countries: ["*"] };
  }
  // 6. Other explicit country code
  if (countryCode !== "") {
    return { code: 6, remote_eligibility: "country_restricted", eligible_countries: [countryCode] };
  }
  // 7. Plain Remote alone or unmapped
  return { code: 7, remote_eligibility: "unknown", eligible_countries: [] };
}
