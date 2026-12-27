/**
 * Rebuild the single-row job-function facet snapshot (public.job_function_facet_snapshot) from
 * public.job_function_facet_counts(null, null).
 *
 * Run by CI after an ingest run, with the service role key in the environment. No time limit here, unlike the edge
 * route: the count is the nine-second GROUP BY a reader used to wait for, and this is where it is allowed to take it.
 *   NEXT_PUBLIC_SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... npx tsx scripts/refresh-job-function-facets.ts
 *
 * Read-only apart from the one cache row. Exits 1 when the RPC fails, when the count comes back empty (an empty
 * snapshot would make the sheet hide every option, so it is never written) or when the row could not be written.
 */
import { createClient } from "@supabase/supabase-js";
import {
  facetSnapshotRefreshNeeded,
  readFacetSnapshotMeta,
  unplacedJobCounts,
  writeFacetSnapshot,
  usableSnapshotRows,
} from "../src/lib/cache/jobFunctionFacetSnapshot";
import { newestCompletedIngest } from "../src/lib/jobs/ingestFreshness";
import { filterRoleWordOnly } from "./job-function-word-categories.mjs";

async function main() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY;
  if (!url || !key) {
    console.error("Missing NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY");
    process.exit(1);
  }
  const supabase = createClient(url, key, { auth: { persistSession: false } });

  // Nothing to rebuild when the row already says everything the ingest table can tell it, and it is not over age
  // (26 Dec 2026). Measured live on build 9b4f5c9af45c: the route was serving a snapshot 108-109 minutes old, because
  // this workflow fires only on `workflow_run` and has no clock of its own. The gate makes the refresh run on a
  // schedule safely - a tick that finds nothing new costs two small reads instead of a 6.9s GROUP BY.
  //
  // A failed gate read refreshes rather than skipping: an unreadable row is not evidence that the counts are current.
  let gate: { refresh: boolean; reason: string } = { refresh: true, reason: "gate-read-failed" };
  try {
    const [meta, newestIngest] = await Promise.all([readFacetSnapshotMeta(supabase), newestCompletedIngest(supabase)]);
    gate = facetSnapshotRefreshNeeded({
      hasSnapshot: Boolean(meta),
      computedAt: meta?.computedAt ?? null,
      newestIngestFinishedAt: newestIngest?.finished_at ?? null,
    });
  } catch (err: any) {
    console.warn(`job-function facets: gate read failed (${err?.message || String(err)}); refreshing rather than skipping`);
  }
  if (!gate.refresh) {
    console.log(
      `job-function facets: skipped (${gate.reason}) - the snapshot already carries the newest completed ingest and is inside the freshness bound. Nothing an ingest has written since then can have changed a count.`,
    );
    return;
  }
  console.log(`job-function facets: refreshing (${gate.reason})`);

  const started = Date.now();
  // Null filters on purpose: the sheet's counts are the whole corpus, and the sheet narrows them client-side by the
  // category the reader picked. A filtered count would be a different question and a different snapshot.
  const { data, error } = await supabase.rpc("job_function_facet_counts", { p_category: null, p_section: null });
  if (error) {
    console.error(`job_function_facet_counts failed: ${error.message || error}`);
    process.exit(1);
  }
  // The next line drops every job the classifier has not placed, so count them here. `::notice` puts it on the run's page.
  const unplaced = unplacedJobCounts(data);
  console.log(`::notice title=Jobs with no job function::${unplaced.noCategory} of ${unplaced.total} active jobs have no category, and ${unplaced.noSection} more have a category but no section`);
  const rows = usableSnapshotRows(data);
  if (!rows) {
    console.error(`job_function_facet_counts returned no usable rows (${Array.isArray(data) ? `${data.length} raw` : typeof data}); snapshot not written`);
    process.exit(1);
  }
  const sections = new Set(rows.filter((r) => !r.pill).map((r) => `${r.category}\u0000${r.section}`));
  const pills = rows.filter((r) => r.pill).length;
  const ok = await writeFacetSnapshot(supabase, rows);
  console.log(
    `job-function facets: ${rows.length} rows (${sections.size} sections, ${pills} pills) in ${Math.round((Date.now() - started) / 1000)}s, row written=${ok}`,
  );
  if (!ok) process.exit(1);

  // After the write, because this count is only a report: a failure here must not cost the snapshot.
  const { count, error: countError } = await filterRoleWordOnly(supabase.from("jobs").select("id", { count: "exact", head: true }).eq("is_active", true));
  console.log(`::notice title=Job function not proven by the title::${countError || count === null
    ? `not counted: ${countError?.message || "no answer"}`
    : `${count} active jobs are in Software or Design, and their title has "engineer" or "designer" and no word that proves the category`}`);
}

main().catch((err) => {
  console.error(err?.message || err);
  process.exit(1);
});
