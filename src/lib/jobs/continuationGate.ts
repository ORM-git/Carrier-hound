/**
 * When /api/jobs/recommended builds its continuation pool (matched rows first, then the rows the hard filters still
 * allow with the role-relevance gate relaxed).
 *
 * CONTINUATION_POOL_ENABLED=true keeps today's rule (always). Without it, the pool is also built when the user set
 * explicit filter-bar filters and the role-gated list is shorter than one page, so a narrow filter (e.g. Country IN +
 * part-time) is never cut down to one or two off-target rows by the role gate. No explicit filter, or a full page of
 * matches, behaves exactly as before.
 */
const ACTIVE_VALUE = (v: string | null | undefined): boolean => {
  const t = (v || "").trim().toLowerCase();
  return Boolean(t) && t !== "all" && t !== "all experience";
};

const FILTER_PARAMS = [
  "category", "country_code", "location", "jobType", "level", "workModel", "datePosted", "date", "experience", "exp",
  "salaryMin", "salary_min", "sourceType", "source_type", "company",
  // Saved-constraint params the client sends with the feed. Without these a request whose only filter was
  // industry, IC/manager, staffing, clearance/citizen, required years or excluded skills counted as unfiltered,
  // so the recommended route paged and built continuation pools as if nothing had been asked for (owner report, 12 Dec).
  "industriesInclude", "industriesExclude", "roleTrack", "excludeStaffing", "excludeClearance", "excludeCitizenOnly",
  "yearsMin", "yearsMax", "excludedSkills",
  // Explicit picks the client sends that this list missed (audit, 25 Dec). A request whose only filter was one of these
  // counted as unfiltered, so the route ranked it like the plain feed: no continuation, no db paging, and a Product pick
  // over 10,126 Product rows could end after one card. countryCode is left out on purpose: the client sends the SAVED
  // country under that name, and a saved preference only ranks.
  "jobFunctionCategory", "jobFunctionSection", "jobFunctionPill",
  "q", "search", "yearsBands",
  "companyTypesInclude", "companyTypesExclude", "excludeTitle", "includeCompany", "excludeCompany",
] as const;

export function hasExplicitFilterParams(searchParams: URLSearchParams): boolean {
  if (searchParams.get("remoteOnly") === "true") return true;
  return FILTER_PARAMS.some((k) => ACTIVE_VALUE(searchParams.get(k)));
}

export function continuationPoolActive(args: { flagOn: boolean; hasCachedIds: boolean; explicitFilters: boolean; matchedCount: number; pageSize: number }): boolean {
  if (args.hasCachedIds) return false;
  if (args.flagOn) return true;
  return args.explicitFilters && args.matchedCount < args.pageSize;
}
