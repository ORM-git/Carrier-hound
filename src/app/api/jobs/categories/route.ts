import { NextResponse } from "next/server";
import { getRequestContext } from "@cloudflare/next-on-pages";
import { getSupabaseAdminClient } from "@/lib/ai/serviceHandler";
import { buildCategoryCatalog } from "@/lib/jobs/categoryCatalog";
import { VISIBLE_SOURCE_FILTER } from "@/lib/jobs/sourcePolicy";

// Edge routes are never prerendered, so no `dynamic` export (it is rejected by the static-export CI build).
export const runtime = "edge";

/** Rows read when the database cannot group for us. Well above the filtered set a reader ever asks for. */
const SCAN_LIMIT = 60_000;

/**
 * The category list both surfaces read, counted from the data under the reader's own filters.
 *
 * Owner report, 12 Dec: the desktop drawer offered 18 categories and none was Data, while the feed's top card was
 * tagged Data; the phone panel had a different 18. One list, built from the data, is what stops the two drifting
 * again - and a category with no jobs behind it never appears, so no option is a dead end.
 *
 * Counted here rather than behind a database function on purpose: a function is DDL, DDL is the owner's to run, and
 * the list must not wait on him. `supabase/migrations/20261212a_jobs_category_counts.sql` stays as the optimisation
 * for when this group-by is measured too slow.
 *
 * `?countryCode=IN&jobType=full-time` narrows the counts the same way the feed narrows its rows.
 */
export async function GET(request: Request) {
  let cfEnv: Record<string, any> | undefined;
  try {
    const ctx = getRequestContext();
    if (ctx?.env) cfEnv = ctx.env as Record<string, any>;
  } catch {}

  const url = new URL(request.url);
  const countryCode = (url.searchParams.get("countryCode") || "").trim();
  const jobType = (url.searchParams.get("jobType") || "").trim();

  let counts: Record<string, number> = {};
  let degraded = false;
  let approximate = false;
  try {
    const admin = getSupabaseAdminClient(cfEnv, false) as any;
    let query = admin
      .from("jobs_public")
      .select("category")
      .or(VISIBLE_SOURCE_FILTER)
      .eq("is_active", true)
      .eq("status", "active");
    if (countryCode && countryCode.toLowerCase() !== "all") query = query.eq("country_code", countryCode.toUpperCase());
    if (jobType && jobType.toLowerCase() !== "all") query = query.eq("job_type", jobType);
    const { data, error } = await query.limit(SCAN_LIMIT);
    if (error) throw error;
    const rows = (data || []) as Array<{ category: string | null }>;
    for (const row of rows) {
      const id = (row.category || "").trim().toLowerCase() || "other";
      counts[id] = (counts[id] || 0) + 1;
    }
    // A truncated scan is a floor, not a count: say so rather than presenting it as the whole corpus.
    approximate = rows.length >= SCAN_LIMIT;
  } catch (err) {
    // No count is a reason to offer no category at all, never a reason to show a hand-kept list that may not match
    // the data. The flag lets the surface stay quiet instead of pretending.
    degraded = true;
    console.warn("category counts unavailable", err);
  }

  const body = degraded
    ? { categories: [], degraded, approximate }
    : { categories: buildCategoryCatalog(counts), degraded, approximate };
  return NextResponse.json(body, { headers: { "cache-control": "public, max-age=300, s-maxage=600", "cloudflare-cdn-cache-control": "max-age=600" } });
}
