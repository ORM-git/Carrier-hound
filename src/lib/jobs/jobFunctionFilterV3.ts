/**
 * Job function filter, section and pill level (Jobright taxonomy). Flag JOB_FUNCTION_PILL_FILTER_ENABLED, default OFF.
 *
 * The picker shipped on 9 Dec is one level: a category list that filters on the old `jobs.category` column. On
 * 18 Dec the owner asked for the sheet to carry the Jobright structure it was built against - 19 categories, 85
 * sections, 288 pills - which is what public.job_function_category / _section / job_function_pill_map now hold.
 * This module is the server half of that: it parses the two new params and names the relation function the feed
 * has to read when either is present.
 *
 * Guests are deliberately excluded. The anon path reads public.jobs_public, which does not carry the job_function
 * columns; rebuilding that view is its own measured change because its last shape change cost the cold-read
 * latency. Until then the guest feed keeps the category filter it has.
 *
 * Values arrive from the sheet as text, so they are matched against the taxonomy by exact name, never by pattern:
 * a pill is a name in Jobright's list, not a search string.
 */

export const JOB_FUNCTION_PILL_FILTER_FLAG = "JOB_FUNCTION_PILL_FILTER_ENABLED";
export const JOB_FUNCTION_FILTER_RPC = "jobs_matching_job_function_filter";
export const JOB_FUNCTION_FACETS_RPC = "job_function_facet_counts";
export const JOB_FUNCTION_CATEGORY_PARAM = "jobFunctionCategory";
export const JOB_FUNCTION_SECTION_PARAM = "jobFunctionSection";
export const JOB_FUNCTION_PILL_PARAM = "jobFunctionPill";

/** Same rule as the flag readers elsewhere: only the literal "true" turns it on. */
export function jobFunctionPillFilterEnabled(value: string | undefined | null): boolean {
  return value === "true";
}

const MAX_VALUES = 12;
const MAX_VALUE_LENGTH = 120;

/**
 * Comma-separated names to a clean list. Names carry spaces and punctuation ("Machine Learning, Deep Learning",
 * "C/C++ Engineer"), so a comma inside a name is the one thing that cannot survive: it is the separator. Callers
 * that need an exact pill containing a comma send it as the only value, which this keeps whole.
 */
export function parseJobFunctionNames(raw: string | null | undefined): string[] {
  if (!raw) return [];
  const out: string[] = [];
  for (const part of raw.split(",")) {
    const value = part.trim().replace(/\s+/g, " ");
    if (!value || value.toLowerCase() === "all") continue;
    if (value.length > MAX_VALUE_LENGTH) continue;
    if (!out.includes(value)) out.push(value);
    if (out.length >= MAX_VALUES) break;
  }
  return out;
}

export type JobFunctionFilterArgs = {
  p_category: string[] | null;
  p_section: string[] | null;
  p_pill: string[] | null;
};

/** The RPC arguments, or null when nothing was asked for. Empty arrays are sent as null so the SQL predicate is skipped. */
export function jobFunctionFilterArgs(input: {
  category?: string | null;
  section?: string | null;
  pill?: string | null;
}): JobFunctionFilterArgs | null {
  const p_category = parseJobFunctionNames(input.category);
  const p_section = parseJobFunctionNames(input.section);
  // Eight pill names carry a comma ("Machine Learning, Deep Learning"), and the picker sends one pill at a time, so
  // the whole value is a candidate too. Splitting alone asked for two names that do not exist and answered no jobs.
  const wholePill = (input.pill ?? "").trim().replace(/\s+/g, " ");
  const splitPills = parseJobFunctionNames(input.pill);
  const p_pill = splitPills.length > 1 && wholePill.length <= MAX_VALUE_LENGTH ? [wholePill, ...splitPills] : splitPills;
  if (!p_category.length && !p_section.length && !p_pill.length) return null;
  return {
    p_category: p_category.length ? p_category : null,
    p_section: p_section.length ? p_section : null,
    p_pill: p_pill.length ? p_pill : null,
  };
}

/**
 * Whether the feed can serve this filter at all. The relation function needs a service key because it reads
 * public.jobs, and it cannot be combined with the industry relation function, which replaces the relation with its
 * own - the same reason the route already answers a degraded page for industry plus excluded skills rather than
 * silently dropping one of them.
 */
/**
 * The args a given reader may actually use. A guest reads jobs_public, which carries none of the job_function
 * columns, so a pill arriving from a shared URL is dropped here by name rather than passed through to a query that
 * cannot honour it: an unfiltered feed that looks filtered is the failure this exists to prevent. The sheet never
 * offers a pill to a guest, so this only ever fires on a shared link.
 */
export function jobFunctionArgsForReader(input: {
  args: JobFunctionFilterArgs | null;
  hasServiceKey: boolean;
}): JobFunctionFilterArgs | null {
  return input.hasServiceKey ? input.args : null;
}

export function jobFunctionFilterServable(input: {
  flagOn: boolean;
  hasServiceKey: boolean;
  args: JobFunctionFilterArgs | null;
  industryActive: boolean;
}): { servable: boolean; reason: "off" | "no-service-key" | "no-filter" | "industry-conflict" | null } {
  if (!input.flagOn) return { servable: false, reason: "off" };
  if (!input.args) return { servable: false, reason: "no-filter" };
  if (!input.hasServiceKey) return { servable: false, reason: "no-service-key" };
  if (input.industryActive) return { servable: false, reason: "industry-conflict" };
  return { servable: true, reason: null };
}

/** The three levels as the page and the feed service hold them. Empty strings mean unset. */
export type JobFunctionPick = { category: string; section: string; pill: string };
export const NO_JOB_FUNCTION: JobFunctionPick = { category: "", section: "", pill: "" };

/** The pick a URL carries. One reader for the first load and for back/forward, so neither can miss a level. */
export function jobFunctionPickFromParams(params: URLSearchParams): JobFunctionPick {
  return {
    category: params.get(JOB_FUNCTION_CATEGORY_PARAM) || "",
    section: params.get(JOB_FUNCTION_SECTION_PARAM) || "",
    pill: params.get(JOB_FUNCTION_PILL_PARAM) || "",
  };
}

/** Puts the pick on a request. Sent only when set, so a request without one is the request that shipped before. */
export function appendJobFunctionParams(
  params: URLSearchParams,
  pick: { jobFunctionCategory?: string | null; jobFunctionSection?: string | null; jobFunctionPill?: string | null }
): void {
  if (pick.jobFunctionCategory) params.set(JOB_FUNCTION_CATEGORY_PARAM, pick.jobFunctionCategory);
  if (pick.jobFunctionSection) params.set(JOB_FUNCTION_SECTION_PARAM, pick.jobFunctionSection);
  if (pick.jobFunctionPill) params.set(JOB_FUNCTION_PILL_PARAM, pick.jobFunctionPill);
}

/** The filter a request may be served with: null when the flag is off, the columns are unreachable, or none was asked. */
export function jobFunctionArgsFromRequest(
  params: URLSearchParams,
  input: { flag: string | undefined | null; hasServiceKey: boolean }
): JobFunctionFilterArgs | null {
  if (!jobFunctionPillFilterEnabled(input.flag)) return null;
  return jobFunctionArgsForReader({ args: jobFunctionFilterArgs(jobFunctionPickFromParams(params)), hasServiceKey: input.hasServiceKey });
}

/**
 * The relation function a feed read starts from when a pill is set, else null and the read starts from its own table.
 * Only a pill needs it, because only the pill lives outside public.jobs; a category or a section is a column, which
 * narrowToJobFunction filters on any relation. The table read stays spelled in the route, where the source-policy
 * guard counts it.
 */
export function jobFunctionRelation(client: any, args: JobFunctionFilterArgs | null): any {
  return args?.p_pill ? client.rpc(JOB_FUNCTION_FILTER_RPC, args) : null;
}

/** The category and section predicate, on whichever relation the read uses. */
export function narrowToJobFunction(query: any, args: JobFunctionFilterArgs | null): any {
  let narrowed = query;
  if (args?.p_category) narrowed = narrowed.in("job_function_category", args.p_category);
  if (args?.p_section) narrowed = narrowed.in("job_function_section", args.p_section);
  return narrowed;
}
