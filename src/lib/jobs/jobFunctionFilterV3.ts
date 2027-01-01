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

import { canonicalJobFunctionNames, canonicalPillName, curatedTree } from "@/lib/jobs/jobFunctionTaxonomy";

export const JOB_FUNCTION_PILL_FILTER_FLAG = "JOB_FUNCTION_PILL_FILTER_ENABLED";
export const JOB_FUNCTION_FILTER_RPC = "jobs_matching_job_function_filter";
/** The exact total for the same filter, one number instead of a row set (26 Dec 2026). */
export const JOB_FUNCTION_FILTER_COUNT_RPC = "jobs_matching_job_function_filter_count";
export const JOB_FUNCTION_CATEGORY_PARAM = "jobFunctionCategory";
export const JOB_FUNCTION_SECTION_PARAM = "jobFunctionSection";
export const JOB_FUNCTION_PILL_PARAM = "jobFunctionPill";

/** Same rule as the flag readers elsewhere: only the literal "true" turns it on. */
export function jobFunctionPillFilterEnabled(value: string | undefined | null): boolean {
  return value === "true";
}

const MAX_VALUES = 12;
/**
 * The same twelve, exported for the control that builds the list this parser reads (27 Dec 2026).
 *
 * `parseJobFunctionNames` stops at twelve and drops the rest without a word, while the pill picker accepted any number:
 * a reader who selected thirteen watched the thirteenth chip sit in the field and never reach the request. One number,
 * two readers - the parser here and the picker's own cap - so the control and the request cannot disagree.
 */
export const MAX_JOB_FUNCTION_VALUES = MAX_VALUES;
const MAX_VALUE_LENGTH = 120;

/**
 * Comma-separated names to a clean list. Names carry spaces and punctuation ("Machine Learning, Deep Learning",
 * "C/C++ Engineer"), so a comma inside a name is the one thing that cannot survive: it is the separator. Callers
 * that need an exact pill containing a comma send it as the only value, which this keeps whole.
 */
/**
 * Multi-value separator (24 Dec 2026). Twelve pill names carry a comma - "Machine Learning, Deep Learning",
 * "Product Manager, B2B/SaaS" - so a comma-joined list cannot carry them: the picker joins a multi-pill selection
 * with a pipe instead, and the pipe is the separator whenever one is present. A single pill (or an older
 * comma-joined link) has no pipe and keeps splitting on the comma, so nothing already in the wild changes meaning.
 */
export const JOB_FUNCTION_LIST_SEPARATOR = "|";

export function parseJobFunctionNames(raw: string | null | undefined): string[] {
  if (!raw) return [];
  const out: string[] = [];
  // A comma is a list separator AND part of a name ("Machine Learning, Deep Learning"), so the whole string is asked
  // first: if it IS a pill name it stays whole and nothing is split. Splitting first served the wrong page - three
  // different Product Manager pills all answered with the "Product Manager" page, measured live 24 Dec 2026 - and for
  // the Machine Learning names it answered nothing at all. A genuine list ("Sales Manager,Data Scientist") is not a
  // pill name, so it falls through to the split below unchanged.
  const whole = raw.trim().replace(/\s+/g, " ");
  // Asked case-insensitively (25 Dec 2026): the same name in another case is the same pill, and a comma inside it is
  // still part of the name. `jobFunctionFilterArgs` resolves the spelling; this only has to decide the split.
  if (whole.length <= MAX_VALUE_LENGTH && !whole.includes(JOB_FUNCTION_LIST_SEPARATOR) && canonicalPillName(whole)) {
    return [whole];
  }
  const separator = raw.includes(JOB_FUNCTION_LIST_SEPARATOR) ? JOB_FUNCTION_LIST_SEPARATOR : ",";
  for (const part of raw.split(separator)) {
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
/**
 * A parsed list in the definition's own spelling, deduped after resolution (two spellings of one name are one value).
 *
 * The filter columns hold the definition's spelling and the comparison is exact, so a name that arrives in another
 * case matched no rows and the page answered its empty card: measured live 25 Dec, `jobFunctionCategory=Healthcare`
 * returned jobs and `jobFunctionCategory=healthcare` returned 200 with an empty list. The name means the same thing
 * in any case, so it is resolved here, once, for every level and for every route that reads these params.
 *
 * A name the definition does not know is passed through untouched: it is not this function's job to decide what an
 * unknown value means, and rewriting it would answer a page the reader did not ask for.
 */
function canonicalNames(names: string[], level: "categories" | "sections" | "pills"): string[] {
  if (!names.length) return names;
  const index = canonicalJobFunctionNames()[level];
  const out: string[] = [];
  for (const name of names) {
    const resolved = index.get(name.toLowerCase()) ?? name;
    if (!out.includes(resolved)) out.push(resolved);
  }
  return out;
}

/** The three levels a job-function filter can be asked at, in the order a request is read, and the codes each refusal
 * carries. Declared in jobFunctionRefusalCodes so the client path can read the codes without the taxonomy, and
 * re-exported here because every server-side reader already imports this module. */
export { UNKNOWN_JOB_FUNCTION_CODES } from "@/lib/jobs/jobFunctionRefusalCodes";
export type { JobFunctionLevel } from "@/lib/jobs/jobFunctionRefusalCodes";
import { UNKNOWN_JOB_FUNCTION_CODES, type JobFunctionLevel } from "@/lib/jobs/jobFunctionRefusalCodes";

/**
 * The first value in a request that the taxonomy does not have, or null when every value is a name it knows.
 *
 * Row 463 answered this for the category level: an unknown name is a predicate no row can match, so it answered an empty
 * 200 carrying `jobFunctionFilter: applied` - a page that says the filter ran and that nothing matched, which is a
 * different statement from "this is not a name". The section and pill levels were left answering it, and the recommended
 * route answered it at all three, so the rule is written once here and read by both routes.
 *
 * Not read through parseJobFunctionNames: that function drops a value over its length cap and drops everything past the
 * twelfth, and a dropped value is the unfiltered feed - the failure the category check exists to prevent. A pill name
 * can carry a comma ("Machine Learning, Deep Learning"), so the whole string is asked first, exactly as the parser asks
 * it; only then is the list split, and a name the taxonomy does not know is reported as it arrived.
 */
export function unknownJobFunctionName(raw: string | null | undefined, level: JobFunctionLevel): string | null {
  if (!raw) return null;
  const index = canonicalJobFunctionNames();
  const known = level === "category" ? index.categories : level === "section" ? index.sections : index.pills;
  const whole = raw.trim().replace(/\s+/g, " ");
  if (
    level === "pill" &&
    whole.length <= MAX_VALUE_LENGTH &&
    !whole.includes(JOB_FUNCTION_LIST_SEPARATOR) &&
    known.has(whole.toLowerCase())
  ) {
    return null;
  }
  const separator = raw.includes(JOB_FUNCTION_LIST_SEPARATOR) ? JOB_FUNCTION_LIST_SEPARATOR : ",";
  for (const part of raw.split(separator)) {
    const name = part.trim().replace(/\s+/g, " ");
    if (!name || name.toLowerCase() === "all") continue;
    if (!known.has(name.toLowerCase())) return name;
  }
  return null;
}

/** Which pick a request names that the taxonomy does not have, or null. Category first, then section, then pill. */
export function unknownJobFunctionPick(input: {
  category?: string | null;
  section?: string | null;
  pill?: string | null;
}): { level: JobFunctionLevel; name: string } | null {
  const levels: Array<[JobFunctionLevel, string | null | undefined]> = [
    ["category", input.category],
    ["section", input.section],
    ["pill", input.pill],
  ];
  for (const [level, raw] of levels) {
    const name = unknownJobFunctionName(raw ?? null, level);
    if (name) return { level, name };
  }
  return null;
}

/** The 400 body both feed routes answer an unknown name with, so the two cannot drift apart. */
export function unknownJobFunctionRefusal(unknown: { level: JobFunctionLevel; name: string }) {
  return {
    error: `Unknown job function ${unknown.level}: ${unknown.name}`,
    code: UNKNOWN_JOB_FUNCTION_CODES[unknown.level],
    level: unknown.level,
    name: unknown.name,
    // Kept for the category level: the shape row 463 shipped, which the client and its cells already read.
    ...(unknown.level === "category" ? { category: unknown.name } : {}),
    jobs: [],
    totalCount: null,
    hasNextPage: false,
    hasMore: false,
    nextCursor: null,
  };
}

export function jobFunctionFilterArgs(input: {
  category?: string | null;
  section?: string | null;
  pill?: string | null;
}): JobFunctionFilterArgs | null {
  const p_category = canonicalNames(parseJobFunctionNames(input.category), "categories");
  const p_section = canonicalNames(parseJobFunctionNames(input.section), "sections");
  const p_pill = canonicalNames(parseJobFunctionNames(input.pill), "pills");
  if (!p_category.length && !p_section.length && !p_pill.length) return null;
  return {
    p_category: p_category.length ? p_category : null,
    p_section: p_section.length ? p_section : null,
    p_pill: p_pill.length ? p_pill : null,
  };
}

/**
 * The section and category picks as conditions on the jobs row, in the form that the section and category indexes can
 * serve in date order (row 352).
 *
 * One name is an equality, not a list of one. PostgREST sends `in` as `= ANY`, and Postgres does not know that a list
 * holds one value: it will not read `jobs_active_section_feed_idx` in its date order, so it reads the whole section and
 * sorts it, or walks the newest jobs until enough of them match. Several names have no single order in the index, so
 * they stay a list.
 */
export function applyJobFunctionColumns<Q>(query: Q, pick: { p_category?: string[] | null; p_section?: string[] | null } | null | undefined): Q {
  let out: any = query;
  for (const [column, names] of [["job_function_section", pick?.p_section], ["job_function_category", pick?.p_category]] as const) {
    if (names?.length) out = names.length === 1 ? out.eq(column, names[0]) : out.in(column, names);
  }
  return out;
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

/**
 * The sections that hold the picked pills, for the read that stands in when the pill function is slow (row 567).
 *
 * A pill needs a join that only the pill function has, so each backup read called that same function again, and a slow
 * pick had no backup at all: the reader got the error card. The sections are columns on the job row, with their own
 * index. The rows are wider than the pick, so a read that uses this says that the job function gave way.
 *
 * Null when the pick has no pill, or when a pill is not in the taxonomy: there is no honest wider list for that one.
 */
export function pillBackupArgs(args: JobFunctionFilterArgs | null): JobFunctionFilterArgs | null {
  if (!args?.p_pill?.length) return null;
  const categories = new Set<string>();
  const sections = new Set<string>();
  for (const pill of args.p_pill) {
    let found = false;
    for (const { category, sections: held } of curatedTree()) {
      for (const { section, pills } of held) {
        if (!pills.some((p) => p.pill === pill)) continue;
        found = true;
        categories.add(category);
        sections.add(section);
      }
    }
    if (!found) return null;
  }
  // A category or section picked beside the pill still holds.
  return { p_category: args.p_category ?? [...categories], p_section: args.p_section ?? [...sections], p_pill: null };
}

/**
 * Whether every value in a parsed pick is a name the taxonomy actually has (25 Dec 2026).
 *
 * The ladder gives the reader's own category away when a page comes up empty or short, and for a pick from the sheet
 * that rung drops the pick and serves rows outside it. That is right for a thin category and wrong for a name the
 * taxonomy does not know: an unresolved name is a typo or a stale link, not a choice the system can honour, and
 * filling the page with rows that match nothing the reader asked for is a worse answer than an empty page - the same
 * lie as a chip that says one thing while the list shows another.
 *
 * Resolution is per level and against the definition, which is also what makes it exact: the parser has already
 * resolved case, so anything still unknown here is genuinely not in the taxonomy.
 */
export function jobFunctionPickResolves(args: JobFunctionFilterArgs | null): boolean {
  if (!args) return false;
  const index = canonicalJobFunctionNames();
  const known = (list: string[] | null, level: "categories" | "sections" | "pills") =>
    !list || list.every((name) => index[level].has(name.toLowerCase()));
  return known(args.p_category, "categories") && known(args.p_section, "sections") && known(args.p_pill, "pills");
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

/**
 * Which half of the pair a refusal is about, in the shape a surface can say (25 Dec 2026).
 *
 * The refusal used to carry one sentence - "Job function filter is unavailable" - and no detail, so the page had
 * nothing to name and fell back to "a temporary issue querying the jobs directory", which is wrong twice: the answer
 * is deterministic, not temporary, and the only advice it offered was to change the country filter, which is not part
 * of the conflict. Measured live on build b9214b2b, 25 Dec, on a Pro session: a pill plus a saved industry showed that
 * card, with "Industry (saved) Cyber Security" and "Sales Manager" both visible in the sidebar beside it.
 *
 * The level matters because the levels do not behave alike: the relation function is what a PILL needs, so the pill is
 * the pick that cannot compose with the industry RPC, while a section or category is a plain equality on a column and
 * can. A surface that names the pair has to name the right half, so the detail comes from the args the route actually
 * used, not from a guess about what the reader clicked.
 */
export type JobFunctionConflict = { jobFunction: "pill" | "section" | "category"; industry: true };

export function jobFunctionConflictDetail(args: JobFunctionFilterArgs | null): JobFunctionConflict | null {
  if (!args) return null;
  if (args.p_pill?.length) return { jobFunction: "pill", industry: true };
  if (args.p_section?.length) return { jobFunction: "section", industry: true };
  if (args.p_category?.length) return { jobFunction: "category", industry: true };
  return null;
}
