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
  const p_pill = parseJobFunctionNames(input.pill);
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
}): { servable: boolean; reason: "off" | "no-service-key" | "no-filter" | null } {
  if (!input.flagOn) return { servable: false, reason: "off" };
  if (!input.args) return { servable: false, reason: "no-filter" };
  if (!input.hasServiceKey) return { servable: false, reason: "no-service-key" };
  // There was an `industry-conflict` reason here, and it could never fire: the route called this with
  // `industryActive: false` hard-coded (recommended/route.ts, 23 Dec), so the guard read like coverage while the
  // conflict it named went undetected. What actually happens with an industry filter active is that `buildPoolQuery`
  // takes the industry RPC branch and never reaches `feedSource()`, so the job-function relation is dropped there.
  // Three shapes are with the owner (23 Dec): name the conflict in the UI and drop the chip; compose the two relation
  // RPCs (cost risk measured: the excluded-skills RPC ran 2.1-5.5s against 288-404ms for the table); or fail closed
  // with a retryable 503, as this route already does for industry + excluded skills. The reason returns with whichever
  // shape he picks - a reason that cannot fire is worse than none, because it reads like a guard.
  return { servable: true, reason: null };
}
