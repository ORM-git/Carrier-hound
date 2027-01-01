/**
 * src/lib/jobs/jobFunctionStamp.ts
 *
 * The rule the ingest stamp applies, written once as readable code: category and section for a new
 * row, from the same map the backfill read.
 *
 * Production applies it in the database, not here: supabase/migrations/20261224a_job_function_stamp_trigger.sql
 * is a BEFORE INSERT trigger on public.jobs, because there are two ingest writers (scripts/ingest.ts
 * and scripts/scraper/engine.py) and one shared function cannot cover both. This module exists so the
 * rule can be read, tested and run offline - it is what the parity harness for the map rebuild uses,
 * and it must stay behaviourally identical to the trigger. If they ever disagree, the trigger is what
 * production did and this file is the bug.
 *
 * Why this exists
 * ---------------
 * Measured 24 Dec 2026, 06:37 IST: of the 71,691 active jobs created on or after 19 Dec, 0 carry a
 * job_function_category. Nothing stamps one at ingest. The 18 Dec backfill filled 520,220 active
 * rows (65.8% of the active corpus) and nothing has written the columns since, so every new job is
 * invisible to the job-function filter and the empty share of the corpus grows every hour.
 *
 * The rule is the table, not code
 * -------------------------------
 * There is no classifier in this repository. The rule that produced every stamped row is
 * `public.job_function_title_map` (434,091 rows: title_key -> category, section, rule), built on
 * 18 Dec outside the repo from the Jobright taxonomy in data/jobright-job-function-taxonomy.json.
 * Re-implementing that here would create a second classifier that drifts from the first. So this
 * module does exactly what the backfill did: it normalises the title and reads the map. One
 * implementation, one answer, and when the map is rebuilt both the backfill and ingest follow it.
 *
 * The key is the map's own key: lower(trim(title)). Verified 24 Dec: 517,405 of 520,220 stamped
 * active rows join the map on exactly that expression. Nothing else is normalised, because the map
 * carries 5,384 keys with internal double spaces and collapsing them here would miss those rows.
 *
 * No fallback, by decision
 * ------------------------
 * A title that is not in the map stays NULL. There is no fallback to a board's own job-function
 * field: that field means something different on every board, and a wrong category is shown to a
 * reader as if it were true while a null is visible and countable. (Decision relayed by the main
 * agent on 24 Dec 2026, from the correspondent the owner authorised.)
 *
 * What it will not do
 * -------------------
 * - It never overwrites a category or a section that is already set. A stored value, from the board or
 *   from an earlier rule set, is not this pass's to replace. What it will do for a row that arrives with
 *   a category is fill the section when the map agrees with that category (sectionVerdict = "fill"),
 *   which the shipped guard did not: until 1 Jan 2027 it returned early on any row with a category, so
 *   a row the map could complete was written without its section.
 * - A title that is not in the map gets nothing, not a guess. Coverage is therefore the map's
 *   coverage (about 72% of active rows at the 18 Dec build) and the rest stays null and countable.
 */

export const JOB_FUNCTION_STAMP_VERSION = "ingest-stamp-2026-12-24.v1";
/** The string the 18 Dec backfill wrote. Ingest writes the same one so the two cannot be told apart wrongly. */
export const JOB_FUNCTION_RULE_SOURCE = "rules:jobright-2026-12-18.v1";

export interface JobFunctionEntry {
  category: string | null;
  section: string | null;
}

export type JobFunctionMap = Map<string, JobFunctionEntry>;

/** The map's own key: lower(trim(title)). Not exported as a general normaliser; it matches the table. */
export function titleKeyForJobFunction(title: string | null | undefined): string {
  return typeof title === "string" ? title.replace(/^\s+|\s+$/g, "").toLowerCase() : "";
}

/** Columns to write for one row, or {} when the map has nothing to say or a value is already set. */
export function jobFunctionColumnsFor(
  title: string | null | undefined,
  map: JobFunctionMap | null,
  existing?: { category?: string | null; section?: string | null } | null,
): Record<string, unknown> {
  if (!map) return {};
  // A row that already carries a section is complete: never overwrite it.
  if (existing && (existing.section ?? null) !== null) return {};
  const hit = map.get(titleKeyForJobFunction(title));
  if (!hit) return {};
  const category = existing?.category ?? null;
  if (category === null) {
    return {
      job_function_category: hit.category,
      job_function_section: hit.section,
      job_function_source: JOB_FUNCTION_RULE_SOURCE,
    };
  }
  // Category already set: fill the section only when the map agrees with that category, and leave the
  // category and its source alone - the category came from somewhere else and relabelling it would be a
  // lie in a column other counts read. Same rule as the section backfill (sectionVerdict).
  if (sectionVerdict(category, hit) !== "fill") return {};
  return { job_function_section: hit.section };
}

/** What the title map can do for a live row that has no section. Only "fill" is a write. */
export type SectionVerdict = "fill" | "category-differs" | "title-has-no-section" | "title-not-in-map";

/**
 * The section backfill's rule (scripts/backfill-job-function-section.ts). It reads the same map as the ingest stamp and
 * decides nothing itself. A row that has a category gets a section only when the map gives that same category, because a
 * section under another category is a pair that no filter can match.
 */
export function sectionVerdict(category: string | null | undefined, hit: JobFunctionEntry | undefined): SectionVerdict {
  if (!hit) return "title-not-in-map";
  if (!hit.category || !hit.section) return "title-has-no-section";
  return category && category !== hit.category ? "category-differs" : "fill";
}

/** Unique, non-empty map keys for a batch of titles, so one request can serve 500 rows. */
export function titleKeysFor(titles: Array<string | null | undefined>): string[] {
  const seen = new Set<string>();
  for (const t of titles) {
    const k = titleKeyForJobFunction(t);
    if (k) seen.add(k);
  }
  return [...seen];
}

/**
 * Read the map rows for one batch of titles. One request per 500 keys, no full-table load: the map
 * is 434,091 rows and an ingest run touches a few thousand titles.
 */
export async function loadJobFunctionRows(
  client: { from: (t: string) => any },
  titles: Array<string | null | undefined>,
  pageSize = 500,
): Promise<JobFunctionMap> {
  const keys = titleKeysFor(titles);
  const map: JobFunctionMap = new Map();
  for (let i = 0; i < keys.length; i += pageSize) {
    const chunk = keys.slice(i, i + pageSize);
    const { data, error } = await client
      .from("job_function_title_map")
      .select("title_key, category, section")
      .in("title_key", chunk);
    if (error) throw new Error(`job_function_title_map read failed: ${error.message}`);
    for (const row of (data ?? []) as Array<{ title_key: string; category: string | null; section: string | null }>) {
      map.set(row.title_key, { category: row.category ?? null, section: row.section ?? null });
    }
  }
  return map;
}

/**
 * Flag and source allowlist. Off unless the flag is exactly "true"; one source first.
 *
 * The allowlist holds **`jobs.source` values - source names** ("greenhouse", "lever"), not `jobs.source_type`
 * values ("ats", "aggregator"). Those are two different taxonomies and confusing them is not hypothetical: the
 * SQL guard shipped on 24 Dec compared `NEW.source_type` ('ats') against a list holding ['greenhouse'], which is
 * false on every row, so the trigger returned every row untouched and 671 rows inserted in 45 minutes were
 * stamped none. This function is the TypeScript mirror of that guard and takes whatever string the caller passes,
 * so it cannot catch the mix-up itself - the callers must pass `job.source`, and the name here says so.
 */
export function jobFunctionStampEnabled(
  flagValue: string | undefined | null,
  source: string | null | undefined,
  allowlist: string | undefined | null,
): boolean {
  if (flagValue !== "true") return false;
  const sources = String(allowlist ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (sources.length === 0) return false;
  return sources.includes(String(source ?? ""));
}
