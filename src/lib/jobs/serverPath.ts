/**
 * Which query answers a Jobs request.
 *
 * The feed has two paths: the server route (/api/jobs/search, which owns every filter the database can
 * apply) and a direct jobs_public query in the browser. The direct path's select is a narrow column list
 * and it does not carry everything the page then filters on, so a filter the server can apply must never
 * be answered by it. Tier must not decide this either: the same URL has to run the same query for a Pro
 * account with a resume and a guest without one.
 */
export type ServerApplicableFilters = {
  category?: string | null;
  countryCode?: string | null;
  location?: string | null;
  level?: string | null;
  jobType?: string | null;
  workModel?: string | null;
  remoteOnly?: boolean;
  experience?: string | null;
  datePosted?: string | null;
  salaryMin?: string | number | null;
  sourceType?: string | null;
  company?: string | null;
  search?: string | null;
  cursor?: string | null;
};

/** Values the filter sheet writes for "no choice", which must not count as a filter. */
const INERT = /^(all|any|any time|all experience|all locations)$/i;

function active(value?: string | null): boolean {
  const trimmed = (value ?? "").trim();
  return trimmed.length > 0 && !INERT.test(trimmed);
}

/** True when a filter control holds a real choice rather than the sheet's no-choice value. */
export function isFilterChoiceActive(value?: string | null): boolean {
  return active(value);
}

/**
 * The one place the path is decided. A filter the server can apply, or a request with no resume to match
 * against, goes to the server route. Tier never enters it: a Pro account with a resume and a filter set
 * must run the same query a guest does, which is the whole defect this replaced.
 */
export function shouldUseServerPath(args: {
  hasServerFilter: boolean;
  candidate: boolean;
  relevanceTerms: readonly string[];
  hasWindow?: boolean;
}): boolean {
  if (args.hasServerFilter) return true;
  if (args.hasWindow) return true;
  if (!args.candidate) return true;
  return args.relevanceTerms.length === 0;
}

export function hasServerApplicableFilter(filters: ServerApplicableFilters): boolean {
  if (filters.remoteOnly) return true;
  const salary = filters.salaryMin;
  if (salary !== undefined && salary !== null && String(salary).trim() !== "") return true;
  return [
    filters.category,
    filters.countryCode,
    filters.location,
    filters.level,
    filters.jobType,
    filters.workModel,
    filters.experience,
    filters.datePosted,
    filters.sourceType,
    filters.company,
    filters.search,
    filters.cursor,
  ].some(active);
}
