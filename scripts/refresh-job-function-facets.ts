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
import { writeFacetSnapshot, usableSnapshotRows } from "../src/lib/cache/jobFunctionFacetSnapshot";

async function main() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY;
  if (!url || !key) {
    console.error("Missing NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY");
    process.exit(1);
  }
  const supabase = createClient(url, key, { auth: { persistSession: false } });
  const started = Date.now();
  // Null filters on purpose: the sheet's counts are the whole corpus, and the sheet narrows them client-side by the
  // category the reader picked. A filtered count would be a different question and a different snapshot.
  const { data, error } = await supabase.rpc("job_function_facet_counts", { p_category: null, p_section: null });
  if (error) {
    console.error(`job_function_facet_counts failed: ${error.message || error}`);
    process.exit(1);
  }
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
}

main().catch((err) => {
  console.error(err?.message || err);
  process.exit(1);
});
