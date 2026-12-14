/**
 * Company-level filters that need a join to public.companies (industry, staffing agency).
 *
 * They travel as ONE relation-returning RPC: two relation RPCs cannot be combined in a single PostgREST request, and
 * the industry filter already had the first one (jobs_matching_industry_filter). Adding the staffing-agency flag to
 * that same function keeps both filters DB-side, so paging, counts and cursors stay exact - the alternative, filtering
 * fetched rows in memory, shortens pages and makes the count a lie.
 *
 * Owner gate: the function must be applied and cost-checked before the route swaps relations, so the flag is a strict
 * "1" and OFF by default. With it off, the staffing exclusion keeps using the curated name list it uses today.
 *
 * Unknown is kept: a job with no company row is never hidden by either filter.
 */
export const COMPANY_FILTERS_RPC = "jobs_matching_company_filters";
export const COMPANY_FILTERS_FLAG = "CM_COMPANY_FILTERS_RPC";

export function companyFiltersRpcReady(value: string | undefined | null): boolean {
  return value === "1";
}

/**
 * The RPC arguments, in the order the SQL declares them. The function carries every company axis that already lives
 * in the industry RPC (industry include/exclude, company type include/exclude) plus the staffing flag, because two
 * relation-returning RPCs cannot be combined in one PostgREST request: a second function would have made
 * "industry + agencies" a 503.
 */
export interface CompanyFiltersArgs {
  p_include_industries: string[];
  p_exclude_industries: string[];
  p_type_include: string[];
  p_type_exclude: string[];
  p_exclude_staffing: boolean;
}

export function companyFiltersArgs(
  include: readonly string[],
  exclude: readonly string[],
  typeInclude: readonly string[],
  typeExclude: readonly string[],
  excludeStaffing: boolean
): CompanyFiltersArgs {
  return {
    p_include_industries: [...include],
    p_exclude_industries: [...exclude],
    p_type_include: [...typeInclude],
    p_type_exclude: [...typeExclude],
    p_exclude_staffing: excludeStaffing === true,
  };
}
