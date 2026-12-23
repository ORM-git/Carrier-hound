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
 * Counts come from public.job_function_facet_counts(null, null) when a service key is in the environment (the CI path,
 * and the same call the snapshot refresh makes). With no key it reads the public /api/jobs/job-functions response, which
 * answers from that function - so the check is runnable by hand without credentials.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { createClient } from "@supabase/supabase-js";
import { compareTaxonomyCoverage, type CoverageCountRow } from "../src/lib/jobs/jobFunctionTaxonomyCoverage";

const CURATED = path.resolve(__dirname, "../data/jobright-job-function-taxonomy.json");
const PUBLIC_FACETS_URL = process.env.FACETS_URL || "https://careermonke.com/api/jobs/job-functions";

async function liveRows(): Promise<CoverageCountRow[]> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY;
  if (url && key) {
    const supabase = createClient(url, key, { auth: { persistSession: false } });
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
}

main().catch((err) => {
  console.error(err?.message || err);
  process.exit(1);
});
