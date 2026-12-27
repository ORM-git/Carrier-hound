/**
 * Does the curated job-function vocabulary still name every function the live corpus carries?
 *
 * The sheet is built from data/jobright-job-function-taxonomy.json (captured 18 Dec 2026) while the feed filters on
 * values the classifier assigns to live jobs. A pill the classifier starts assigning after a capture exists on jobs and
 * cannot be selected, so those jobs are unreachable through the job-function filter. This check prints the deny at each
 * of the three levels and exits 1 when there is any, which is what stops a refreshed capture from shipping blind.
 *
 *   npx tsx scripts/check-job-function-taxonomy-coverage.ts
 *
 * Counts come from the snapshot row the refresh step in the same workflow run just wrote, and from
 * public.job_function_facet_counts(null, null) only when that row is not there or is too old to be this run's. Both
 * answer the same question - the refresh calls the function with the same null arguments - and until 26 Dec 2026 this
 * check called the function a second time, so every ingest cycle paid for the same whole-corpus GROUP BY twice, seconds
 * apart (owner decision: the refresh runs once, the check reads what it wrote). With no key it reads the public
 * /api/jobs/job-functions response, which answers from the snapshot - so the check is runnable by hand without
 * credentials.
 *
 * How "the refresh did not write" is detected: the snapshot's own computed_at against FACETS_SNAPSHOT_MAX_AGE_SECONDS.
 * The refresh writes computed_at at write time and this check runs seconds later in the same run, so a row inside the
 * bound is this run's row. A row outside it means the refresh failed, was skipped, or this is a by-hand run - and a deny
 * report about a stale snapshot is a report about the wrong day, so the check pays for the function instead of guessing.
 * There is no separate run marker to keep in step with the row, and the fallback direction is the safe one: too old means
 * query live, never serve it anyway. The bound is 900s by default; set FACETS_SNAPSHOT_MAX_AGE_SECONDS=0 to force the
 * function, or a larger value on a by-hand run that wants the cheap path.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { createClient } from "@supabase/supabase-js";
import { compareTaxonomyCoverage, type CoverageCountRow } from "../src/lib/jobs/jobFunctionTaxonomyCoverage";
import { readFacetSnapshot } from "../src/lib/cache/jobFunctionFacetSnapshot";
import { compareTagParity } from "../src/lib/jobs/jobFunctionTagParity";

const CURATED = path.resolve(__dirname, "../data/jobright-job-function-taxonomy.json");
const PUBLIC_FACETS_URL = process.env.FACETS_URL || "https://careermonke.com/api/jobs/job-functions";

/** Default reuse bound: the refresh runs seconds before this check in the same workflow run. */
const SNAPSHOT_MAX_AGE_MS = (() => {
  const raw = Number(process.env.FACETS_SNAPSHOT_MAX_AGE_SECONDS ?? "900");
  return Number.isFinite(raw) && raw >= 0 ? raw * 1000 : 900_000;
})();

const humanAge = (ms: number): string => (ms < 0 ? "in the future" : ms < 90_000 ? `${Math.round(ms / 1000)}s` : `${(ms / 60_000).toFixed(1)}m`);

async function liveRows(): Promise<CoverageCountRow[]> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY;
  if (url && key) {
    const supabase = createClient(url, key, { auth: { persistSession: false } });
    // The snapshot reader drops rows with no category or no section (the unclassified bucket); compareTaxonomyCoverage
    // skips exactly those rows too, so reading the row here cannot change a number the report prints.
    const snapshot = await readFacetSnapshot(supabase);
    const ageMs = snapshot ? Date.now() - snapshot.computedAt : Number.POSITIVE_INFINITY;
    if (snapshot && ageMs <= SNAPSHOT_MAX_AGE_MS) {
      console.log(`facet counts: reading the snapshot written ${humanAge(ageMs)} ago, not re-running job_function_facet_counts`);
      return snapshot.rows;
    }
    console.log(
      snapshot
        ? `facet counts: snapshot is ${humanAge(ageMs)} old, past the ${SNAPSHOT_MAX_AGE_MS / 1000}s reuse bound, so this run did not write it - running job_function_facet_counts`
        : "facet counts: no usable snapshot row - running job_function_facet_counts",
    );
    const { data, error } = await supabase.rpc("job_function_facet_counts", { p_category: null, p_section: null });
    if (error) throw new Error(`job_function_facet_counts failed: ${error.message || error}`);
    return (data || []) as CoverageCountRow[];
  }
  const res = await fetch(PUBLIC_FACETS_URL);
  if (!res.ok) throw new Error(`${PUBLIC_FACETS_URL} answered ${res.status}`);
  const body: any = await res.json();
  const rows: CoverageCountRow[] = [];
  for (const category of body.categories || []) {
    for (const section of category.sections || []) {
      rows.push({ category: category.category, section: section.section, pill: null, jobs: section.jobs ?? 0 });
      for (const pill of section.pills || []) rows.push({ category: category.category, section: section.section, pill: pill.pill, jobs: pill.jobs ?? 0 });
    }
  }
  return rows;
}

/**
 * The tag/column invariant, checked in the same scheduled pass as the coverage report (27 Dec 2026).
 *
 * public.job_function_tags is the source of truth for a job's taxonomy and jobs.job_function_category is the rank-1
 * mirror search reads, so a disagreement is a reader seeing one category on a card and the filter counting another.
 * The fast direction (an active row with a category and no rank-1 tag - the rows a category filter cannot see) runs
 * every pass; the two directions that drive from the whole tag table run only when JOB_FUNCTION_TAG_PARITY_FULL=1,
 * because a check too expensive to run is a check that stops running. The verdict is never read as clean when a
 * direction was skipped: compareTagParity reports those as not run and this prints them.
 */
async function checkTagParity(): Promise<void> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY;
  if (!url || !key) {
    console.log("tag parity: skipped, no service key in this environment (the check needs the table, not the public API)");
    return;
  }
  const full = process.env.JOB_FUNCTION_TAG_PARITY_FULL === "1";
  const supabase = createClient(url, key, { auth: { persistSession: false } });
  const { data, error } = await supabase.rpc("job_function_tag_parity", { p_full: full });
  if (error) throw new Error(`job_function_tag_parity failed: ${error.message || error}`);
  const verdict = compareTagParity((data as Array<{ check_name: string; mismatches: number | string | null }>) ?? []);
  if (verdict.notRun.length) {
    console.log(`tag parity: not run on this pass (${verdict.notRun.join(", ")}); set JOB_FUNCTION_TAG_PARITY_FULL=1 for the exhaustive pass`);
  }
  if (!verdict.ok) {
    for (const failure of verdict.failures) console.error(`FAIL: tag parity - ${failure}`);
    console.error("FAIL: the category column and the tag table disagree, so a card and a filter can show different categories for the same job");
    process.exit(1);
  }
  console.log("OK: tag parity - no active category is missing its rank-1 tag and no tag disagrees with its column");
}

async function main() {
  const curated = JSON.parse(readFileSync(CURATED, "utf8")).taxonomy || {};
  const report = compareTaxonomyCoverage(curated, await liveRows());
  const pct = (n: number) => `${report.live.jobs ? ((100 * n) / report.live.jobs).toFixed(4) : "0.0000"}%`;
  console.log(`live corpus: ${report.live.categories} categories, ${report.live.sections} sections, ${report.live.pills} pills, ${report.live.jobs} jobs`);
  for (const level of ["category", "section", "pill"] as const) {
    const list = report.denies[level];
    console.log(`${level}: ${list.length} denied, ${report.deniedJobs[level]} jobs (${pct(report.deniedJobs[level])})`);
    for (const deny of list.slice(0, 20)) console.log(`  - ${deny.category} / ${deny.section ?? "(category)"} / ${deny.pill ?? "(section)"}: ${deny.jobs}`);
    if (list.length > 20) console.log(`  ... and ${list.length - 20} more`);
  }
  console.log(`dead ends in the no-snapshot fallback: ${report.deadEnds.sections.length} sections, ${report.deadEnds.pills.length} pills carry no live jobs`);
  const denied = report.denies.category.length + report.denies.section.length + report.denies.pill.length;
  if (denied > 0) {
    console.error(`FAIL: ${denied} live function(s) are not in the curated vocabulary; extend ${path.basename(CURATED)} before shipping it`);
    process.exit(1);
  }
  console.log("OK: every live function is named by the curated vocabulary");
  await checkTagParity();
}

main().catch((err) => {
  console.error(err?.message || err);
  process.exit(1);
});
